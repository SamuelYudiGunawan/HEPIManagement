"use strict";

const { Readable } = require("stream");
const { driveClient } = require("./google");
const { withRetry } = require("./retry");

function escapeQueryValue(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function listChildren(folderId) {
  const drive = await driveClient();
  const files = [];
  let pageToken;
  do {
    const res = await withRetry(() => drive.files.list({
      q: `'${escapeQueryValue(folderId)}' in parents and trashed = false`,
      fields: "nextPageToken, files(id,name,mimeType,modifiedTime,createdTime,webViewLink)",
      pageSize: 1000,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    }));
    files.push.apply(files, res.data.files || []);
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return files;
}

// Same as listChildren, plus each item's permissions (owner view). Items the
// account cannot share come back without a permissions field.
async function listChildrenWithPermissions(folderId) {
  const drive = await driveClient();
  const files = [];
  let pageToken;
  do {
    const res = await withRetry(() => drive.files.list({
      q: `'${escapeQueryValue(folderId)}' in parents and trashed = false`,
      fields: "nextPageToken, files(id,name,mimeType,permissions(id,type,role,emailAddress,domain))",
      pageSize: 1000,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    }));
    files.push.apply(files, res.data.files || []);
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return files;
}

async function getFile(fileId, fields) {
  const drive = await driveClient();
  const res = await withRetry(() => drive.files.get({
    fileId,
    fields: fields || "id,name,mimeType,modifiedTime,createdTime,webViewLink,parents",
    supportsAllDrives: true
  }));
  return res.data;
}

const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";

function isGoogleDocMime(mimeType) {
  return mimeType === GOOGLE_DOC_MIME;
}

// A narrative file downloaded straight (alt=media) works for a plain .txt,
// but a native Google Doc — e.g. adminkantor opened the .txt with "Google
// Docs" to edit it, which converts it in place — has no raw byte content to
// download that way and needs to be exported as plain text instead.
async function getFileText(fileId, mimeType) {
  const drive = await driveClient();
  if (isGoogleDocMime(mimeType)) {
    const res = await withRetry(() => drive.files.export(
      { fileId, mimeType: "text/plain" },
      { responseType: "arraybuffer" }
    ));
    return Buffer.from(res.data).toString("utf8");
  }
  const res = await withRetry(() => drive.files.get(
    { fileId, alt: "media", supportsAllDrives: true },
    { responseType: "arraybuffer" }
  ));
  return Buffer.from(res.data).toString("utf8");
}

// Raw bytes for a direct download (form-listing PDFs, property photos) —
// proxied through our own server rather than Drive's public share links, so
// it works regardless of link-sharing settings and needs no Google sign-in
// from the person clicking Download.
async function getFileBytes(fileId) {
  const meta = await getFile(fileId, "id,name,mimeType");
  return { buffer: await getFileContent(fileId), name: meta.name, mimeType: meta.mimeType };
}

async function getFileContent(fileId) {
  const drive = await driveClient();
  const res = await withRetry(() => drive.files.get(
    { fileId, alt: "media", supportsAllDrives: true },
    { responseType: "arraybuffer" }
  ));
  return Buffer.from(res.data);
}

function responseHeader(res, name) {
  const headers = (res && res.headers) || {};
  const value = typeof headers.get === "function" ? headers.get(name) : headers[name];
  return String(value || "");
}

// Resolves as soon as Drive answers with headers, so the caller can pass the
// bytes on to the browser while they are still arriving instead of waiting
// for the whole file first.
async function openFileStream(fileId) {
  const drive = await driveClient();
  const res = await withRetry(() => drive.files.get(
    { fileId, alt: "media", supportsAllDrives: true },
    { responseType: "stream" }
  ));
  // The client unpacks a compressed response, so its length header would
  // not match the bytes that come out; the size is only known otherwise.
  const encoding = responseHeader(res, "content-encoding").trim().toLowerCase();
  const compressed = !!encoding && encoding !== "identity";
  return {
    stream: res.data,
    mimeType: responseHeader(res, "content-type").split(";")[0].trim().toLowerCase(),
    size: compressed ? 0 : Number(responseHeader(res, "content-length")) || 0
  };
}

function errorStatus(err) {
  return err ? Number(err.code || (err.response && err.response.status)) || 0 : 0;
}

async function createFolder(parentId, name) {
  const drive = await driveClient();
  const res = await withRetry(() => drive.files.create({
    requestBody: {
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentId]
    },
    fields: "id,name,webViewLink",
    supportsAllDrives: true
  }));
  return res.data;
}

async function findChildFolder(parentId, name) {
  const drive = await driveClient();
  const res = await withRetry(() => drive.files.list({
    q: `'${escapeQueryValue(parentId)}' in parents and name = '${escapeQueryValue(name)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id,name,webViewLink)",
    pageSize: 10,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true
  }));
  return (res.data.files && res.data.files[0]) || null;
}

async function getOrCreateChildFolder(parentId, name) {
  const existing = await findChildFolder(parentId, name);
  if (existing) return existing;
  return createFolder(parentId, name);
}

async function createUniqueListingFolder(monthFolderId, baseName) {
  if (!(await findChildFolder(monthFolderId, baseName))) {
    return createFolder(monthFolderId, baseName);
  }
  let n = 2;
  while (await findChildFolder(monthFolderId, baseName + " (" + n + ")")) {
    n++;
  }
  return createFolder(monthFolderId, baseName + " (" + n + ")");
}

async function uploadFile(parentId, name, mimeType, buffer) {
  const drive = await driveClient();
  // Readable.from(buffer) is recreated on every retry attempt (see withRetry) —
  // safe because `buffer` is a plain Buffer, not a stream that gets drained.
  const res = await withRetry(() => drive.files.create({
    requestBody: {
      name,
      parents: [parentId],
      mimeType: mimeType || "application/octet-stream"
    },
    media: {
      mimeType: mimeType || "application/octet-stream",
      body: Readable.from(buffer)
    },
    fields: "id,name,webViewLink,createdTime",
    supportsAllDrives: true
  }));
  return res.data;
}

async function replaceFileContent(fileId, name, mimeType, buffer) {
  const drive = await driveClient();
  // Readable.from(buffer) is recreated on every retry attempt (see withRetry) —
  // safe because `buffer` is a plain Buffer, not a stream that gets drained.
  const res = await withRetry(() => drive.files.update({
    fileId,
    requestBody: {
      name,
      mimeType: mimeType || "application/octet-stream"
    },
    media: {
      mimeType: mimeType || "application/octet-stream",
      body: Readable.from(buffer)
    },
    fields: "id,name,webViewLink,modifiedTime",
    supportsAllDrives: true
  }));
  return res.data;
}

// Moves a file to Drive's trash (recoverable for ~30 days) rather than
// permanently deleting it — used when replacing a set of uploaded photos so
// a mistaken edit isn't unrecoverable.
async function trashFile(fileId) {
  const drive = await driveClient();
  await withRetry(() => drive.files.update({
    fileId,
    requestBody: { trashed: true },
    supportsAllDrives: true
  }));
}

async function renameFile(fileId, newName) {
  const drive = await driveClient();
  const res = await withRetry(() => drive.files.update({
    fileId,
    requestBody: { name: newName },
    fields: "id,name",
    supportsAllDrives: true
  }));
  return res.data;
}

async function moveFile(fileId, fromFolderId, toFolderId) {
  const drive = await driveClient();
  const res = await withRetry(() => drive.files.update({
    fileId,
    addParents: toFolderId,
    removeParents: fromFolderId,
    fields: "id,name,parents",
    supportsAllDrives: true
  }));
  return res.data;
}

async function shareAnyoneReader(fileId) {
  const drive = await driveClient();
  await withRetry(() => drive.permissions.create({
    fileId,
    requestBody: { role: "reader", type: "anyone" },
    supportsAllDrives: true
  }));
}

// The Google account the app runs as. Permission syncing never removes it,
// so the app cannot lock itself out of a folder it was given access to.
async function getSelfEmail() {
  const drive = await driveClient();
  const res = await withRetry(() => drive.about.get({ fields: "user(emailAddress)" }));
  return String((res.data.user && res.data.user.emailAddress) || "").toLowerCase();
}

async function listPermissions(fileId) {
  const drive = await driveClient();
  const list = [];
  let pageToken;
  do {
    const res = await withRetry(() => drive.permissions.list({
      fileId,
      fields: "nextPageToken, permissions(id,type,role,emailAddress,domain)",
      pageSize: 100,
      pageToken,
      supportsAllDrives: true
    }));
    list.push.apply(list, res.data.permissions || []);
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return list;
}

// Shares without Drive's invitation email: the agent already knows about the
// folder from the website, and Drive's email would only add noise.
async function shareWithUser(fileId, email, role) {
  const drive = await driveClient();
  const res = await withRetry(() => drive.permissions.create({
    fileId,
    sendNotificationEmail: false,
    requestBody: { type: "user", role: role || "reader", emailAddress: email },
    fields: "id",
    supportsAllDrives: true
  }));
  return res.data;
}

async function deletePermission(fileId, permissionId) {
  const drive = await driveClient();
  await withRetry(() => drive.permissions.delete({
    fileId,
    permissionId,
    supportsAllDrives: true
  }));
}

async function searchRecentTxt(sinceIso) {
  const drive = await driveClient();
  const q = "mimeType = 'text/plain'"
    + " and (createdTime > '" + sinceIso + "' or modifiedTime > '" + sinceIso + "')"
    + " and trashed = false";
  const res = await withRetry(() => drive.files.list({
    q,
    fields: "files(id,name,modifiedTime,createdTime)",
    pageSize: 20,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true
  }));
  return res.data.files || [];
}

function folderWebUrl(folderId) {
  return "https://drive.google.com/drive/folders/" + folderId;
}

module.exports = {
  listChildren,
  listChildrenWithPermissions,
  getFile,
  getFileText,
  getFileBytes,
  getFileContent,
  openFileStream,
  errorStatus,
  isGoogleDocMime,
  createFolder,
  findChildFolder,
  getOrCreateChildFolder,
  createUniqueListingFolder,
  uploadFile,
  replaceFileContent,
  renameFile,
  moveFile,
  trashFile,
  shareAnyoneReader,
  getSelfEmail,
  listPermissions,
  shareWithUser,
  deletePermission,
  searchRecentTxt,
  folderWebUrl
};
