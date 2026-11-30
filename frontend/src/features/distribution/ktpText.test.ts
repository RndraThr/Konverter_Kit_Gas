import { expect, test } from 'vitest';
import { mergeReads } from './ktpReader';
import { farmerOf, ktpOf, nikIn, occupationIn, parseKtp, parseKtps, recipientFarmer, type KtpLine, type KtpText } from './ktpText';

// Invented people; the layout is the one of a KTP.
const at = (text: string, left: number, top: number, width = 300): KtpLine => ({ text, left, top, right: left + width, bottom: top + 30 });
const card: [string, string][] = [['NIK', '3507010506820001'], ['Nama', 'BUDI CONTOH'], ['Tempat/Tgl Lahir', 'MALANG, 05-06-1982'], ['Jenis Kelamin', 'LAKI-LAKI'],
  ['Alamat', 'DUSUN KRAJAN'], ['RT/RW', '003/012'], ['Kel/Desa', 'SUKO MAJU'], ['Kecamatan', 'SUKO'], ['Agama', 'ISLAM'], ['Status Perkawinan', 'KAWIN'], ['Pekerjaan', 'PETANI/PEKEBUN']];
const columns = (shift = 0, drop: string[] = []) => card.flatMap(([label, value], i) => [
  ...(drop.includes(label) ? [] : [at(label, 10, 40 + i * 40, 150)]), ...(drop.includes(value) ? [] : [at(`: ${value}`, 220, 40 + i * 40 + shift)])]);
const whole: KtpText = { nik: '3507010506820001', name: 'BUDI CONTOH', occupation: 'PETANI/PEKEBUN', address: 'DUSUN KRAJAN RT 003 RW 012', village: 'SUKO MAJU', district: 'SUKO' };

test('a NIK survives the usual misreadings and must be a possible one', () => {
  expect(nikIn('NIK : 3507014506820001')).toBe('3507014506820001');
  expect(nikIn('3S07014506B2000b')).toBe('3507014506820006');
  for (const no of ['NIK 350701450682000', '35070145068200011', '3507019906820001', '3507014513820001']) expect(nikIn(no)).toBe('');
});

test('label and value on one line, or as two columns that do not stand level', () => {
  expect(parseKtp(card.map(([label, value], i) => at(`${label} : ${value}`, 10, 40 + i * 40)))).toEqual(whole);
  for (const shift of [-40, -18, 0, 18, 40]) expect(parseKtp(columns(shift))).toEqual(whole);
});

test('the religion is never taken for the district, nor the district for the village', () => {
  for (const drop of [['SUKO'], ['SUKO', 'Agama'], ['SUKO', 'Kecamatan'], ['SUKO', 'Kecamatan', 'Kel/Desa', 'Agama']])
    for (const shift of [0, -40, 40]) expect(parseKtp(columns(shift, drop)).district).toBe('');
  expect(parseKtp(columns(0, ['SUKO MAJU', 'Kel/Desa', 'Kecamatan']))).toMatchObject({ village: '', district: 'SUKO' });
});

test('occupations: a farm labourer is no farmer, a fisherman is for the officer', () => {
  expect(occupationIn('W1RASWA5TA')).toBe('WIRASWASTA');
  for (const no of ['ISLAM', 'KAWIN', 'WNI', 'SITI CONTOH']) expect(occupationIn(no)).toBe('');
  expect([farmerOf('PETANI/PEKEBUN'), farmerOf('BURUH TANI/PERKEBUNAN'), farmerOf('NELAYAN/PERIKANAN'), farmerOf('')]).toEqual([true, false, null, null]);
});

test('only the card of the recipient answers for them', () => {
  const other: KtpText = { ...whole, nik: '3507014506850002', occupation: 'WIRASWASTA' };
  expect(recipientFarmer([whole], undefined, false)).toBe(true);
  expect(recipientFarmer([whole, other], undefined, false)).toBeNull();
  expect(recipientFarmer([other], undefined, true)).toBeNull();
  expect(recipientFarmer([other, whole], whole.nik, true)).toBe(true);
  expect(recipientFarmer([other], whole.nik, false)).toBeNull();
  expect(ktpOf([whole, other])).toBeUndefined();
  expect(parseKtps([at('NOMOR URUT', 0, 0)])).toEqual([]);
});

test('what one way of reading misses another fills in', () => {
  const none: KtpText = { nik: '', name: '', occupation: '', address: '', village: '', district: '' };
  expect(mergeReads([[], [{ ...none, nik: whole.nik }], [{ ...none, nik: '1', occupation: 'GURU' }]])).toEqual([{ ...none, nik: whole.nik, occupation: 'GURU' }]);
  expect(mergeReads([[], []])).toEqual([]);
});
