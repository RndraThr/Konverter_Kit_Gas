import { expect, test, type Locator, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { navigateDashboard } from './navigation';

const username = 'e2e.admin';
const password = 'Konkit-E2E-Password-2026';

async function expectNoHorizontalOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function chooseOption(trigger: Locator, optionName: string | RegExp) {
  await trigger.click();
  await trigger.page().getByRole('option', { name: optionName, exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email atau username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page.getByText('Login berhasil. Mengarahkan ke dashboard…')).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard/);
});

test('DCP3 to completed package distribution', async ({ page }, testInfo) => {
	test.setTimeout(120_000);
  const project = testInfo.project.name;
  const mobile = project === 'mobile';
  const schedule = `E2E Wajo ${project}`;
  const cleanName = `Penerima Bersih E2E ${project}`;
  const storedCleanName = cleanName.toUpperCase();
  const cleanNIK = project === 'desktop' ? '9100000000000001' : '9100000000000002';

  await navigateDashboard(page, 'Persiapan program', mobile);
  await page.getByRole('tab', { name: 'Jadwal' }).click();
  await expect(page.getByText(schedule, { exact: true })).toBeVisible();
  await expect.poll(() => page.getByRole('tablist').evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(false);
  await expectNoHorizontalOverflow(page);

  await navigateDashboard(page, 'DCP3', mobile);
  await chooseOption(page.getByRole('combobox', { name: 'Jadwal distribusi' }), `Wajo E2E - ${schedule}`);
  await page.getByRole('button', { name: /Lanjut ke upload/ }).click();
  await page.getByLabel('Pilih file DCP3').setInputFiles(resolve(process.cwd(), '..', '.cache', 'e2e', `dcp3-${project}.xlsx`));
  await page.getByRole('button', { name: 'Unggah dan baca file' }).click();
  await expect(page.getByRole('heading', { name: 'Cocokkan kolom Excel' })).toBeVisible();
  for (const [field, column] of [
    ['Nama lengkap', 'Nama'], ['NIK', 'NIK'],
    ['Nomor kartu petani', 'No Kartu Petani'], ['Alamat', 'Alamat'],
    ['Desa / kelurahan', 'Desa'], ['Kecamatan', 'Kecamatan'], ['Nomor telepon', 'No HP'],
	]) await chooseOption(page.getByRole('combobox', { name: new RegExp(`^${field}`) }), column);
  await page.getByRole('button', { name: /Periksa data/ }).click();
  await expect(page.getByText(cleanName, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Import 2 data' }).click();
  await expect(page.getByRole('heading', { name: '2 data selesai diproses' })).toBeVisible();

  await navigateDashboard(page, 'Pendistribusian', mobile);
  await chooseOption(page.getByRole('combobox', { name: 'Jadwal distribusi' }), `Wajo E2E / ${schedule}`);
  await page.getByRole('button', { name: 'Buat Nomor 1' }).click();
  await page.getByRole('button', { name: 'Mulai dokumentasi' }).click();
  const mesin = page.getByRole('region', { name: 'POS Mesin' });
  await expect(page.getByRole('heading', { name: 'Nomor bagi #1' })).toBeVisible();
  await mesin.getByRole('textbox', { name: 'Serial Number Mesin', exact: true }).fill(`MESIN-${project}`);
  await mesin.getByRole('textbox', { name: 'Serial Number Konkit/Reducer', exact: true }).fill(`KONKIT-${project}`);
  await mesin.getByRole('button', { name: 'Simpan nomor seri' }).click();
  await expect(mesin.getByText('Nomor seri tersimpan.')).toBeVisible();

  const dokumen = page.getByRole('region', { name: 'POS Dokumen' });
  await dokumen.getByLabel('Tanggal distribusi').fill(new Date().toISOString().slice(0, 10));
  // Titik serah: shared list of the regency; a new name creates the location.
  await dokumen.getByLabel('Lokasi penyerahan').fill('Balai Desa E2E');
  await dokumen.getByRole('button', { name: /simpan titik serah/i }).click();
  await expect(dokumen.getByText('Wajib diisi sebelum penyerahan diselesaikan.', { exact: false })).toBeHidden();

  // Who the recipient is, step by step: found and linked, their identity, their signature.
  await dokumen.getByRole('button', { name: 'KTP belum ada? Cari penerima dulu' }).click();
  const stepper = page.getByRole('dialog', { name: 'Nomor bagi #1' });
  const search = stepper.getByRole('searchbox');
  await search.fill('9100000000000099');
  // People who already received a package are not offered as candidates.
  await expect(stepper.getByRole('button', { name: /9100 0000 0000 0099/ })).toHaveCount(0);
  await search.fill(cleanNIK);
  await stepper.getByRole('button', { name: new RegExp(storedCleanName) }).click();
  await stepper.getByRole('button', { name: 'Ya, hubungkan' }).click();
  await stepper.getByLabel('Alamat sesuai KTP (wajib)').fill('DUSUN E2E RT 01 RW 02');
  await stepper.getByLabel('Telepon (boleh nanti)').fill('081234567890');
  await stepper.getByRole('button', { name: 'Petani', exact: true }).click();
  await stepper.getByRole('button', { name: 'Lanjut' }).click();
  // The KTP is photographed later, with the other photos.
  await stepper.getByRole('button', { name: 'Nanti' }).click();
  await stepper.getByRole('button', { name: 'Tanda tangan', exact: true }).click();
  const signaturePad = page.getByLabel('Area tanda tangan penerima');
  await expect(signaturePad).toBeVisible();
  await page.waitForTimeout(300);
  const pad = await signaturePad.boundingBox();
  expect(pad).not.toBeNull();
  await page.mouse.move(pad!.x + 30, pad!.y + pad!.height / 2);
  await page.mouse.down();
  for (const [dx, dy] of [[80, -30], [140, 25], [200, -20], [260, 15]]) await page.mouse.move(pad!.x + dx, pad!.y + pad!.height / 2 + dy, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Simpan tanda tangan' }).click();
  await stepper.getByRole('button', { name: 'Selesai', exact: true }).click();
  await expect(stepper).toBeHidden();
  await expect(dokumen.getByRole('img', { name: `Tanda tangan ${storedCleanName}` })).toBeVisible();

  // Filled in from the template of the schedule, so folded.
  await dokumen.getByRole('button', { name: /^Data peralatan/ }).click();
  await chooseOption(dokumen.getByLabel('Merk/Tipe Mesin'), /Shark/i);
  await expect(dokumen.getByRole('textbox', { name: 'Serial Number Mesin', exact: true })).toHaveValue(`MESIN-${project.toUpperCase()}`);
  await chooseOption(dokumen.getByLabel('Merk Konkit/Reducer'), /Ergas/i);
  await chooseOption(dokumen.getByLabel('Selang Hisap & Buang'), /Triliunhose/i);
  await dokumen.getByRole('button', { name: 'Simpan data peralatan' }).click();

  const imagePath = resolve(process.cwd(), '..', 'web', 'static', 'images', 'konkit-aceh-recipient.jpg');
	const requiredPhotoLabels = [
		'Foto Mesin Baru dan Nomor Urut',
		'Foto Nomor Seri Mesin Baru dan Nomor Urut',
		'Foto KTP dan Nomor Urut',
		'Foto KK dan Nomor Urut',
		'Foto Kartu Tani atau Surat Keterangan dan Nomor Urut',
		'Foto Surat Keterangan Luas Lahan dan Nomor Urut',
		'Foto Penerima dengan KTP dan Nomor Urut',
		'Foto Penerima dengan Paket Distribusi beserta Toolkit, Manual Book, Kartu Garansi, dan Nomor Urut (di depan banner backdrop)',
		'Foto Penerima dengan Teknisi dan Nomor Urut (di depan banner backdrop)',
		'Foto Penerima untuk Training dan Nomor Urut (di depan banner pelatihan teknis)',
		'Foto Penerima dengan Mesin Lama dan Nomor Urut',
	];
	for (const label of requiredPhotoLabels) {
		const slot = page.locator('article').filter({ has: page.getByRole('heading', { name: label, exact: true }) });
		const uploadResponse = page.waitForResponse((response) => response.request().method() === 'POST' && /\/api\/v1\/distribution\/slots\/.+\/media$/.test(response.url()));
		await slot.getByLabel('Pilih galeri').setInputFiles(imagePath);
		const response = await uploadResponse;
		expect(response.ok(), `${response.status()} ${await response.text()}`).toBe(true);
		// The KTP is held against the data first.
		if (label.startsWith('Foto KTP ')) await page.getByRole('dialog', { name: /^Cek KTP/ }).getByRole('button', { name: 'Selesai', exact: true }).click();
		await expect(slot.getByText('Lengkap', { exact: true })).toBeVisible();
  }
	const firstPhotoSlot = page.locator('article').filter({ has: page.getByRole('heading', { name: requiredPhotoLabels[0], exact: true }) });
	await firstPhotoSlot.getByRole('button', { name: /^Lihat / }).click();
	await expect(page.getByRole('dialog', { name: /^Preview / })).toBeVisible();
	await expect(page.getByLabel('Tingkat zoom foto')).toHaveText('100%');
	await page.getByRole('button', { name: 'Perbesar foto' }).click();
	await expect(page.getByLabel('Tingkat zoom foto')).toHaveText('125%');
	await page.keyboard.press('Escape');
  await expect(page.locator('#slot-complete').getByRole('button', { name: 'Selesaikan Distribusi' })).toBeEnabled();
  await page.locator('#slot-complete').getByRole('button', { name: 'Selesaikan Distribusi' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Konfirmasi distribusi' })).toContainText('Aksi ini tidak dapat dibatalkan');
  await page.getByRole('button', { name: 'Konfirmasi Penyerahan' }).click();
	await expect(page.getByText('Distribusi selesai', { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
	await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('distribution-completed.png'), fullPage: true });
  await page.screenshot({ path: testInfo.outputPath(`konkit-${project}-final.png`), fullPage: true });
});
