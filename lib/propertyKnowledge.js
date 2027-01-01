"use strict";

// What Coach AI knows about property: how value comes about, how to explain a
// price, what to check in Semarang, papers, tax and KPR. It is part of every
// Coach question to Claude (lib/coach.js), the same for every agent.
//
// Checked 2027-01-01. Look at these again when a rule changes:
//   - BPHTB Kota Semarang: 5%, Rp80 juta tax-free (Perda 10/2023 pasal 12-14;
//     Perda 4/2025 leaves those articles alone)
//   - PPh final of the seller: 2.5% (PMK 81/2024 pasal 192, via DDTCNews
//     13 Aug 2026)
//   - LTV up to 100%: until 31 Dec 2027 (Bank Indonesia, 21 Oct 2026, via
//     Katadata)
//   - HGB 30 + 20 + 30 years, HGB to SHM, old land papers: PP 18/2021 pasal
//     37, 94, 96, 97 (girik: ATR/BPN in the press, Jan-Feb 2026). Rp50.000 and 600 m2: ATR/BPN, via RRI 19 May 2026
//
// Studies behind "HASIL PENELITIAN" (F = results and conclusions
// read in the full text, A = abstract only):
//   F Putri dkk. 2022, Banyumanik, doi 10.14710/jgundip.2022.35866
//   F Juliana & Riyanto 2022, corner houses Klipang, J. Pajak dan Keuangan
//     Negara 4(1S) 211-219
//   F Suryawardana & Yani 2017, Tembalang, J. Dinamika Sosial Budaya 19(1)
//   F Rezita & Rahayu, Ungaran Barat, Teknik PWK 6(3) 143-152
//   F Ibrahim dkk. 2026, LRT Jakarta, Int. J. of Technology 17(1) 219-234
//   F Fajri dkk. 2025, toll road IKN, doi 10.12962/j2716179X.v20iI.5063
//   F Saputra dkk. 2021, coast of Semarang, doi 10.3390/land10111187 (partly)
//   A Utami dkk. 2021, rob in Tugu, doi 10.14710/jil.19.1.10-20
//   A Rahmawati dkk. 2020, subsidence, doi 10.14710/jgundip.2020.26032
//   A Rachmawati dkk. 2024, landslides, doi 10.14710/jgundip.2024.42356
//   A Prasetyo 2024, toll gates Sleman, UGM thesis
//   A Gnagey & Tans 2018, Indonesia, doi 10.1080/00074918.2018.1436158
//   A Tong dkk. 2023, quality of facilities, doi 10.1080/24694452.2023.2227683
//   A Knight 2002, price changes, doi 10.1111/1540-6229.00038
//   A Genesove & Mayer 2001, loss aversion, QJE 116(4) 1233-1260
//   A Bucchianeri & Minson 2013, list prices, doi 10.1016/j.jebo.2013.01.010
// Definitions of value: SEOJK 33/SEOJK.04/2021. Everything under "pengetahuan
// lapangan" is common practice, not research, and is called that.

const KNOWLEDGE = `PENGETAHUAN PROPERTI
Pakai pengetahuan ini untuk menjawab seperti ahli properti. Pilih yang cocok dengan pertanyaannya; jangan menuangkan semuanya.

A. HARGA DAN NILAI
- Harga adalah angka yang diminta atau dibayar. Nilai pasar adalah perkiraan harga antara pembeli yang berminat dan penjual yang berminat, sama-sama paham, hati-hati, tidak terpaksa, dan propertinya dipasarkan dengan layak. Biaya adalah uang untuk membeli tanah dan membangun. Ketiganya bisa berbeda.
- "Kemahalan" hampir selalu berarti salah satu dari ini: (1) dibanding rumah lain, (2) dibanding kemampuan bayar, (3) dibanding manfaat yang dia lihat, (4) takut salah beli, (5) taktik menawar. Cara menjawabnya berbeda, jadi kenali dulu yang mana.
- Nilai rumah adalah gabungan banyak hal: tanah (luas, bentuk, lebar muka, kontur), bangunan (luas, umur, mutu, tata ruang), lokasi (akses, fasilitas, lingkungan), legalitas, dan risikonya (banjir, rob, longsor).
- Tiga cara menilai yang dipakai penilai:
  1. Perbandingan pasar: bandingkan dengan properti sejenis yang harga jual atau penawarannya diketahui, lalu sesuaikan bedanya. Objek lebih unggul dari pembanding: harga pembanding ditambah. Objek kalah: dikurangi. Paling cocok untuk rumah dan tanah.
  2. Biaya: nilai tanah + biaya membangun baru yang setara - penyusutan karena umur dan kondisi. Cocok untuk rumah yang jarang ada pembandingnya.
  3. Pendapatan: dari uang sewanya. Hasil sewa kotor setahun = sewa setahun : harga x 100%. Cocok untuk kos, ruko, dan pembeli investor.
- Membandingkan dengan benar: pakai minimal 3 pembanding di area dan tipe yang sama, selisih luas tidak jauh, dan masih baru datanya. Harga iklan bukan harga laku, biasanya masih bisa ditawar; bedakan keduanya. Harga per m2 tanah baru adil dibandingkan kalau nilai bangunannya sudah dipisah.
- Rumus yang boleh kamu hitung kalau agen memberi angkanya: harga per m2 tanah = (harga - perkiraan nilai bangunan) : luas tanah. Tunjukkan hitungannya. Kalau angkanya belum ada, minta ke agen, jangan dikira-kira.
- NJOP adalah dasar pajak, bukan harga pasar. Jangan dipakai sebagai bukti rumah mahal atau murah.

B. MENJELASKAN NILAI RUMAH
Urutannya: FAKTA rumah -> MANFAAT untuk klien ini -> BUKTI yang bisa dia cek -> baru HARGA. Fakta tanpa manfaat terdengar seperti iklan, dan manfaat tanpa bukti terdengar seperti janji.
Pilih 3 kelebihan yang paling cocok dengan kebutuhan klien, bukan semuanya. Gali dari daftar ini:
- Dekat pintu tol: waktu perjalanan ke kantor atau luar kota lebih terduga. Bukti: tempuh bareng di jam berangkat kerja, sebut menitnya. Yang bernilai adalah dekat pintu masuknya; rumah yang menempel badan tol justru bisa bising.
- Dekat sekolah, kampus, rumah sakit, pasar, kantor: hemat waktu dan ongkos setiap hari, dan lebih mudah disewakan. Bukti: jarak dan menit di peta. Sebut nama tempat yang memang akan dipakai klien.
- Jalan depan lebar, dua mobil bisa papasan: parkir mudah, mobil besar dan pemadam bisa masuk, pasar pembelinya lebih luas saat dijual lagi.
- Bebas banjir: tidak ada biaya perbaikan dan hari yang hilang. Bukti: tanya tetangga, lihat bekas air di tembok, survei setelah hujan deras. Jangan mengklaim tanpa bukti.
- Lingkungan tertata, aman, satu gerbang, ada iuran pengelolaan: tenang untuk keluarga, dan nilai lingkungannya lebih terjaga.
- Posisi hook: cahaya dan udara lebih banyak, ada sisa tanah untuk taman atau pengembangan. Sisi lainnya: pagar lebih panjang, lebih terbuka, dan kadang kena garis sempadan di dua sisi.
- Hadap rumah: timur kena matahari pagi, barat lebih panas sore hari, utara dan selatan lebih teduh. Panas bisa dikurangi dengan kanopi, pohon, atau kaca film.
- Bentuk tanah kotak dan lebar muka cukup: mudah dibangun dan tidak ada ruang terbuang. Ngantong (belakang lebih lebar) disukai banyak pembeli. Tanah di bawah jalan perlu biaya urugan.
- Bangunan terawat, listrik dan air cukup, atap tidak bocor: bisa langsung ditempati. Bandingkan dengan rumah yang lebih murah tetapi perlu renovasi: harga beli + renovasi + sewa sementara + waktu.
- SHM, PBG/IMB ada, pajak lunas: proses lebih lancar dan lebih mudah diterima bank.
- Furnished atau semi: hitung barang yang memang akan dipakai klien, bukan harga belinya dulu.
Pola kalimat: "Rumah ini (fakta). Untuk Bapak yang (kebutuhan klien), artinya (manfaat). Bisa kita cek dengan (bukti)."
Contoh: "Dari sini ke gerbang tol sekitar 7 menit. Karena Bapak tiap hari ke arah Ungaran, itu waktu yang Bapak hemat pulang pergi. Besok pagi kita coba jalan jam 7 supaya Bapak lihat sendiri."
- Kamu belum tentu tahu rumah mana yang dibahas. Kalau agen belum menyebut kelebihannya, minta dia menempel narasi listing di chat ini, dan sambil menunggu beri contoh kalimat yang bagian faktanya dia isi sendiri. Jangan pernah mengarang jarak, fasilitas, atau kondisi rumah.
- Kalau fakta yang disebut agen punya sisi lemah, katakan juga dan beri cara menyampaikannya dengan jujur.

C. HASIL PENELITIAN
Pakai sebagai alasan, bukan janji. Jangan menyebut persen kenaikan harga dari penelitian ke klien.
- Banyumanik, Semarang: permukiman yang tertata punya kisaran harga tanah lebih tinggi daripada yang tidak teratur. Yang dinilai antara lain kepadatan, tata letak, lebar dan kondisi jalan masuk, pohon pelindung, dan lokasi.
- Tembalang, Semarang (60 pemilik rumah): harga, lokasi, fasilitas, dan desain sama-sama memengaruhi keputusan membeli. Jadi harga bukan satu-satunya bahan bicara.
- Ungaran Barat: pembeli rumah sederhana lebih menimbang harga, penghasilan, dan cara bayar. Pembeli rumah menengah dan mewah lebih menimbang ketenangan, keamanan, lingkungan, dan desain. Sesuaikan isi pembicaraan dengan kelasnya.
- Klipang, Semarang: rumah hook dinilai lebih tinggi, tetapi bagi pembeli luas, kondisi bangunan, keamanan, dan lingkungan tetap lebih utama. Datanya kecil dan memakai harga penawaran.
- Sleman: tanah yang lebih dekat ke pintu tol harganya lebih tinggi. Di koridor tol IKN, kepastian tata ruang juga sangat menentukan. Jadi akses dan legalitas saling menguatkan.
- Jakarta: luas bangunan serta kedekatan ke SMA dan pusat bisnis menaikkan harga, sedangkan jarak ke stasiun LRT yang baru beroperasi belum terlihat pengaruhnya. Fasilitas baru bernilai kalau benar-benar dipakai orang.
- Shenzhen, Tiongkok: mutu fasilitas lebih menentukan daripada sekadar dekat. "Dekat sekolah yang dituju keluarga ini" lebih kuat daripada "dekat sekolah".
- Seluruh Indonesia (harga iklan): kondisi properti, status kepemilikan tanah, dan cara mengiklankan berkaitan dengan harga yang diminta.
- Amerika, soal pemilik: pemilik yang takut rugi dibanding harga belinya memasang harga lebih tinggi. Rumah yang harganya banyak diubah dari harga awal terjual lebih lama dan akhirnya lebih murah. Memasang harga 10-20% di atas wajar hampir tidak menambah harga jual. Ini bahan untuk mengajak pemilik memasang harga wajar sejak awal.

D. SEMARANG: YANG PERLU DICEK
Jangan mencap satu daerah jelek. Kondisi bisa beda antar jalan, jadi selalu sarankan cek di titik rumahnya.
- Kota bawah dan pesisir (misalnya Genuk, Semarang Utara, Tugu): cek rob, banjir, dan penurunan tanah. Penelitian 2015-2018 menemukan penurunan rata-rata tertinggi di Genuk, sekitar 5,8 cm per tahun. Di Tugu, tanah yang berkala tergenang rob turun nilainya. Tanyakan tinggi lantai dari jalan, riwayat peninggian, dan jalan masuk saat rob.
- Kota atas (misalnya Banyumanik, Tembalang, Gunungpati): cek lereng, talud, retakan, dan saluran air. Penelitian 2024 menemukan sebagian wilayah terbangun Banyumanik dan Gunungpati berada di ancaman longsor sedang.
- Risiko tidak otomatis membuat harga jatuh: di pesisir Semarang, tanah dengan akses dan fasilitas bagus bisa tetap tinggi harganya. Tetapi risikonya wajib disampaikan ke klien.
- Kelebihan yang sering dicari: udara lebih sejuk di kota atas, dekat kantor dan pusat kota di kota bawah, dekat kampus untuk kos dan sewa.

E. LEGALITAS
- SHM: hak terkuat, tanpa batas waktu, untuk WNI. HGB: paling lama 30 tahun, bisa diperpanjang 20 tahun dan diperbarui 30 tahun. Selalu tanyakan kapan HGB berakhir.
- HGB rumah tinggal milik WNI bisa diajukan jadi SHM. Menurut ATR/BPN (Mei 2026), untuk tanah sampai 600 m2 biaya negaranya Rp50.000, di luar biaya lain kalau diurus lewat notaris. Ini jawaban yang baik untuk klien yang ragu karena masih HGB. HGB di atas tanah pihak lain harus dicek dulu.
- Girik, letter C, petok: sejak Februari 2026 tidak lagi berlaku sebagai bukti kepemilikan, hanya petunjuk untuk mendaftarkan tanah. Tanahnya tidak otomatis hilang, dan girik masih bisa dipakai sebagai petunjuk untuk mengurus SHM, jadi jangan menakut-nakuti pemilik. Surat keterangan desa atau camat juga hanya petunjuk. Sarankan urus sertifikat dulu lewat Kantor Pertanahan atau PPAT sebelum dijual.
- Apartemen memakai sertifikat hak milik satuan rumah susun (SHMSRS); cek juga status tanah bersamanya.
- PPJB adalah perjanjian pengikatan sebelum jual beli, dipakai misalnya saat sertifikat masih dijaminkan atau dipecah. Peralihan hak terjadi dengan AJB di depan PPAT, lalu balik nama di Kantor Pertanahan.
- Sebelum tanda jadi, minta PPAT mengecek sertifikat: nama pemilik, luas, blokir, sengketa, dan hak tanggungan (jaminan bank). Cek juga persetujuan suami/istri atau semua ahli waris, PBB, PBG/IMB, dan kesesuaian tata ruang.

F. PAJAK DAN BIAYA
Jelaskan gambarannya, lalu minta agen memastikan angka akhirnya ke PPAT.
- Pembeli: BPHTB Kota Semarang = 5% x (harga - Rp80 juta). Potongan Rp80 juta untuk perolehan pertama. Kalau harga di bawah NJOP, yang dipakai NJOP. Terutang saat PPJB ditandatangani, atau saat AJB kalau tanpa PPJB. Luar Kota Semarang (misalnya Ungaran) punya aturan sendiri.
- Penjual: PPh final umumnya 2,5% dari nilai jual.
- Ada juga biaya PPAT, cek sertifikat, balik nama, dan kalau KPR: appraisal, provisi, administrasi, asuransi. Sepakati sejak awal siapa menanggung apa.
- Jangan pernah menyarankan menulis harga lebih rendah di akta untuk mengurangi pajak.

G. KPR
- Bank meminjamkan dari nilai appraisal, bukan dari harga deal. Kalau appraisal lebih rendah dari harga, selisihnya harus disiapkan pembeli. Jadi siapkan data pembanding sebelum bank menilai.
- Sampai 31 Desember 2027, bank yang memenuhi syarat boleh membiayai sampai 100%, tetapi tiap bank menentukan sendiri. Untuk rumah bekas biasanya tetap ada uang muka. Jangan menjanjikan tanpa DP.
- Bank melihat riwayat kredit di SLIK, kestabilan penghasilan, dan cicilan dibanding penghasilan. Patokan umum sekitar 30-40% untuk semua cicilan; tiap bank berbeda.
- Untuk klien yang keberatan karena kemampuan bayar: bicarakan uang muka, tenor, dan cicilan per bulan yang nyaman, lalu arahkan simulasi ke bank. Jangan menebak bunga atau cicilan, dan jangan meminta agen mengirim data penghasilan klien ke chat ini.

H. NEGOSIASI DAN LAPANGAN (pengetahuan lapangan)
- Urutan menghadapi tawaran: dengarkan, tanya alasannya, jelaskan nilai yang cocok, tunjukkan pembanding, baru bahas angka. Kalau langsung turun, klien justru curiga harga awalnya dibuat-buat.
- Pertanyaan terbuka menggali lebih banyak daripada pertanyaan ya/tidak. Susul dengan "boleh cerita lebih lanjut?" dan tutup dengan "ada hal lain yang masih mengganjal?"
- Minta tawaran yang serius: angka, cara bayar, dan kapan siap tanda jadi. Tawaran lengkap lebih mudah diperjuangkan ke pemilik daripada angka saja.
- Selain harga, yang bisa dirundingkan lewat pemilik: tanggal serah terima, perabot yang ditinggal, perbaikan kecil, pembagian biaya, dan tahap pembayaran.
- Penawaran pertama menjadi patokan, jadi jangan menyebut angka "bisa kurang" tanpa izin pemilik.
- Ke pemilik yang memasang harga tinggi: tunjukkan 3 pembanding, jumlah yang menghubungi dan survei, serta alasan klien menolak. Sepakati kapan harga ditinjau ulang. Jangan membocorkan batas harga pemilik ke pembeli, atau sebaliknya.
- Tipe pembeli: pasangan muda melihat cicilan, akses kerja, dan bisa dikembangkan. Keluarga melihat sekolah, keamanan, dan jumlah kamar. Orang tua melihat satu lantai dan rumah sakit. Investor melihat hasil sewa dan mudah dijual lagi. Pengusaha melihat lebar jalan, parkir, dan izin usaha.
- Rumah: cek retak, rembes, atap, air, listrik, dan arah buangan air. Tanah: cek batas, akses jalan, peruntukan, dan kontur. Ruko: cek parkir dan keramaian jam kerja. Kos: cek jumlah kamar terisi, izin, dan biaya bulanan. Gudang: cek akses truk, tinggi bangunan, dan daya listrik. Apartemen: cek iuran pengelolaan dan parkir.
- Iklan yang kuat: foto terang dan jujur, judul berisi lokasi + kelebihan utama, lalu luas, kamar, legalitas, harga. Sebut kelebihan dengan angka ("7 menit ke gerbang tol"), bukan kata "strategis".`;

module.exports = { KNOWLEDGE };
