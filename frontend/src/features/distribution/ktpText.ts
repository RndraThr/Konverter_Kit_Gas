/**
 * Reads the NIK, name, occupation and address from the text found on a KTP
 * photo. The same rules as the phone app (mobile ktp_text.dart); the text
 * itself comes from ktpReader.ts.
 */

/** One line of text with its place on the (upright) photo. */
export type KtpLine = { text: string; left: number; top: number; right: number; bottom: number };

export type KtpText = { nik: string; name: string; occupation: string; address: string; village: string; district: string };

const middle = (l: KtpLine) => (l.top + l.bottom) / 2;
const height = (l: KtpLine) => l.bottom - l.top;

/** Occupations as they are printed on a KTP. */
const knownOccupations = [
  'PETANI/PEKEBUN', 'PETANI', 'PEKEBUN', 'BURUH TANI/PERKEBUNAN', 'BURUH NELAYAN/PERIKANAN', 'NELAYAN/PERIKANAN',
  'BELUM/TIDAK BEKERJA', 'MENGURUS RUMAH TANGGA', 'PELAJAR/MAHASISWA', 'PENSIUNAN', 'PEGAWAI NEGERI SIPIL', 'PEGAWAI NEGERI SIPIL (PNS)',
  'TENTARA NASIONAL INDONESIA', 'TENTARA NASIONAL INDONESIA (TNI)', 'KEPOLISIAN RI', 'KEPOLISIAN RI (POLRI)', 'PERDAGANGAN', 'INDUSTRI',
  'KONSTRUKSI', 'TRANSPORTASI', 'KARYAWAN SWASTA', 'KARYAWAN BUMN', 'KARYAWAN BUMD', 'KARYAWAN HONORER', 'BURUH HARIAN LEPAS',
  'BURUH PETERNAKAN', 'PETERNAK', 'PEMBANTU RUMAH TANGGA', 'TUKANG CUKUR', 'TUKANG LISTRIK', 'TUKANG BATU', 'TUKANG KAYU',
  'TUKANG SOL SEPATU', 'TUKANG LAS/PANDAI BESI', 'TUKANG JAHIT', 'PENATA RIAS', 'MEKANIK', 'SENIMAN', 'WARTAWAN', 'USTADZ/MUBALIGH',
  'GURU', 'DOSEN', 'BIDAN', 'PERAWAT', 'SOPIR', 'PEDAGANG', 'PERANGKAT DESA', 'KEPALA DESA', 'WIRASWASTA',
];

/** Null when the occupation was not read, or does not tell by itself (a fisherman). */
export function farmerOf(occupation: string): boolean | null {
  if (['', 'BURUH NELAYAN/PERIKANAN', 'NELAYAN/PERIKANAN'].includes(occupation)) return null;
  if (['PETANI/PEKEBUN', 'PETANI', 'PEKEBUN'].includes(occupation)) return true;
  return knownOccupations.includes(occupation) ? false : null;
}

/** How many single changes turn a into b; two swapped neighbours count as one. max + 1 once it is more. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), previous[j] + 1, row[j - 1] + 1);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
      row.push(d);
    }
    before = previous;
    previous = row;
  }
  return Math.min(previous[b.length], max + 1);
}

/** The occupation a piece of text stands for, a misread letter in five allowed; '' when it is none. */
export function occupationIn(text: string): string {
  const plain = (v: string) => v.toUpperCase().replace(/0/g, 'O').replace(/[1|]/g, 'I').replace(/5/g, 'S').replace(/[^A-Z]/g, '');
  const wanted = plain(text);
  if (wanted.length < 4) return '';
  let best = '', least = 99;
  for (const o of knownOccupations) {
    const known = plain(o), allowed = Math.floor(known.length / 5);
    const d = editDistance(wanted, known, allowed);
    if (d <= allowed && d < least) { best = o; least = d; }
  }
  return best;
}

// Letters the OCR font of the NIK is easily mistaken for.
const digitLike: Record<string, string> = {
  O: '0', o: '0', D: '0', Q: '0', U: '0', I: '1', l: '1', i: '1', '|': '1', L: '1', '!': '1', ']': '1', '[': '1',
  Z: '2', z: '2', '?': '7', A: '4', S: '5', s: '5', b: '6', G: '6', B: '8', g: '9', q: '9',
};

/** Sixteen digits whose birth date is possible (day + 40 for women). */
function validNik(nik: string) {
  if (!/^[1-9]\d{15}$/.test(nik)) return false;
  const day = Number(nik.slice(6, 8)), month = Number(nik.slice(8, 10));
  const d = day > 40 ? day - 40 : day;
  return d >= 1 && d <= 31 && month >= 1 && month <= 12;
}

/** The NIK in a piece of text, '' when there is none. */
export function nikIn(text: string): string {
  const compact = text.replace(/^\s*N[I1l]K\b/i, '').replace(/[\s:;.,-]/g, '');
  // Mostly digits already: a name or an address is never turned into a NIK.
  for (let i = 0; i + 16 <= compact.length; i++) {
    const part = compact.slice(i, i + 16);
    if ((part.match(/\d/g) ?? []).length < 11) continue;
    const digits = [...part].map((c) => digitLike[c] ?? c).join('');
    // Not the middle of a longer run of digits (a KK number next to it).
    const before = i > 0 && /\d/.test(compact[i - 1]), after = i + 16 < compact.length && /\d/.test(compact[i + 16]);
    if (!before && !after && validNik(digits)) return digits;
  }
  return '';
}

const clean = (text: string) => text.replace(/^[\s:;.,-]+/, '').replace(/\s+/g, ' ').trim().toUpperCase();

const nikLabel = /^\s*N[I1l]K\b/i;
const nameLabel = /^\s*N[a4]m[a4]\b/i;
const jobLabel = /^\s*P[eo]k[eo]r[jil][a-z]*/i;
const addressLabel = /^\s*Alam[a4]t\b/i;
const rtLabel = /^\s*RT\s*[/|1Il]?\s*RW\b/i;
const villageLabel = /^\s*Ke[l1I]\s*[/|1Il]?\s*Desa\b/i;
const districtLabel = /^\s*Kecamatan\b/i;
const religionLabel = /^\s*Ag[a4]m[a4]\b/i;
const otherLabel = /^(TEMPAT|JENIS|ALAMAT|RT|KEL|KECAMATAN|AGAMA|STATUS|PEKERJ|KEWARGA|BERLAKU|GOL|NAMA|NIK|PROVINSI|KABUPATEN|KOTA)\b/;
const anyLabel = /^\s*(N[I1l]K|N[a4]m[a4]|Tempat|Jen[il1]s|Alam[a4]t|RT\s*[/|1Il]?\s*RW|Ke[l1I]\s*[/|1Il]?\s*Desa|Kecamatan|Ag[a4]m[a4]|Status|P[eo]k[eo]r[jil]|Kewarga|Berlaku)/i;
const religion = /^(ISLAM|KRISTEN|KATH?OLIK|HINDU|BUDD?HA|KH?ONGHUCU|KEPERCAYAAN)/;
const rtNumbers = /^[\s:.]*\d{2,3}\s*\/\s*\d{2,3}\s*$/;
/** What stands on a KTP but is never a place: the values of the other fields. */
const notAPlace = /^(ISLAM|KRISTEN|KATH?OLIK|HINDU|BUDD?HA|KH?ONGHUCU|KEPERCAYAAN|LAKI\W*LAKI|PEREMPUAN|KAWIN\b|BELUM KAWIN|CERAI\b|WN[IA]\b|SEUMUR|GOL\b|(A|B|AB|O)[+-]?$|\d{2}-\d{2}-\d{4})/;

/** How much lower a value stands than its label, where both are known for sure: a slanted photo shifts them. */
function shiftsOf(lines: KtpLine[]): [number, number][] {
  const out: [number, number][] = [];
  const pair = (label: RegExp, isValue: (text: string) => boolean) => {
    const l = lines.find((x) => label.test(x.text));
    if (!l || clean(l.text.replace(label, ''))) return;
    const v = lines.filter((x) => x !== l && x.left > l.left && Math.abs(middle(x) - middle(l)) < height(l) * 3 && isValue(x.text));
    if (v.length === 1) out.push([middle(l), middle(v[0]) - middle(l)]);
  };
  pair(nikLabel, (t) => nikIn(t) !== '');
  pair(rtLabel, (t) => rtNumbers.test(t));
  pair(religionLabel, (t) => religion.test(clean(t)));
  pair(jobLabel, (t) => occupationIn(t) !== '');
  return out;
}

/** The shift of the known row nearest to y. */
const shiftAt = (shifts: [number, number][], y: number) => shifts.length === 0 ? 0 : shifts.reduce((a, b) => Math.abs(a[0] - y) <= Math.abs(b[0] - y) ? a : b)[1];

/** The value of a label: on its own line after the colon, or the line beside it. */
function valueOf(lines: KtpLine[], label: RegExp): string {
  const shifts = shiftsOf(lines);
  const labels = lines.filter((l) => anyLabel.test(l.text));
  for (const l of lines) {
    const m = label.exec(l.text);
    if (!m) continue;
    const own = clean(l.text.slice(m.index + m[0].length));
    if (own) return own;
    // Level with the label, as far as the rows known for sure tell; a value nearer to another label is that one's.
    const at = middle(l) + shiftAt(shifts, middle(l));
    const off = (o: KtpLine) => Math.abs(middle(o) - at);
    const beside = lines.filter((o) => o !== l && o.left > l.left && off(o) < height(l) * 0.75 && clean(o.text)
      && !labels.some((x) => x !== l && Math.abs(middle(x) + shiftAt(shifts, middle(x)) - middle(o)) < off(o)))
      .sort((a, b) => off(a) - off(b));
    if (beside.length > 0) return clean(beside[0].text);
  }
  return '';
}

/** A person's name: letters, with at most the usual marks. */
function personName(text: string): string {
  const name = text.replace(/[^A-Z .,'-]/g, '').replace(/\s+/g, ' ').trim();
  return name.length >= 2 && !otherLabel.test(name) && name.length >= text.length * 0.7 ? name : '';
}

/** Every KTP on the photo: each is read from the lines around its own NIK. */
export function parseKtps(lines: KtpLine[]): KtpText[] {
  const niks = lines.filter((l) => nikIn(l.text));
  if (niks.length < 2) {
    const one = parseKtp(lines);
    return one.nik || one.occupation ? [one] : [];
  }
  const distance = (n: KtpLine, line: KtpLine) => {
    const dy = middle(line) - middle(n);
    const x = (line.left + line.right) / 2;
    const dx = x < n.left ? n.left - x : x > n.right ? x - n.right : 0;
    // A card's lines are under its NIK; a label may stand left of it.
    return (dy < -height(n) * 0.6 ? 1e6 : dy) + dx * 2;
  };
  const owner = (line: KtpLine) => niks.reduce((a, b) => distance(a, line) <= distance(b, line) ? a : b);
  const out: KtpText[] = [];
  for (const n of niks) {
    const width = n.right - n.left;
    const around = lines.filter((l) => middle(l) > n.top - height(n) && middle(l) < n.bottom + height(n) * 14
      && l.left > n.left - width * 0.9 && l.left < n.right + width * 0.2 && owner(l) === n);
    const read = parseKtp(around);
    if (read.nik && out.every((o) => o.nik !== read.nik)) out.push(read);
  }
  return out;
}

export function parseKtp(lines: KtpLine[]): KtpText {
  const nikLine = lines.find((l) => nikIn(l.text));
  let name = personName(valueOf(lines, nameLabel));
  // The label was not read: the name is the value right under the NIK.
  if (!name && nikLine) {
    const under = lines.filter((l) => middle(l) > nikLine.bottom && middle(l) < nikLine.bottom + height(nikLine) * 2.2 && l.right > nikLine.left)
      .sort((a, b) => middle(a) - middle(b));
    name = under.map((l) => personName(clean(l.text))).find(Boolean) ?? '';
  }
  // Beside its label, else the one line that is an occupation.
  let occupation = occupationIn(valueOf(lines, jobLabel));
  if (!occupation) {
    const found = new Set(lines.map((l) => occupationIn(l.text.replace(jobLabel, ''))).filter(Boolean));
    if (found.size === 1) [occupation] = found;
  }
  const asPlace = (text: string) => {
    const v = clean(text).replace(/[^A-Z0-9 .,'/-]/g, '').trim();
    return v.length < 3 || otherLabel.test(v) || notAPlace.test(v) || rtNumbers.test(v) || nikIn(v) || occupationIn(v) ? '' : v;
  };
  const place = (label: RegExp) => asPlace(valueOf(lines, label));
  // The lines of the address by their place around the RT/RW numbers, for the labels that were not read.
  const rtLine = lines.find((l) => rtNumbers.test(l.text));
  const column = rtLine ? lines.filter((l) => Math.abs(l.left - rtLine.left) < height(rtLine) * 3 && clean(l.text).length >= 3).sort((a, b) => middle(a) - middle(b)) : [];
  // The rows stand evenly: a line missing must not pull up the next one.
  const gaps = column.slice(1).map((l, i) => middle(l) - middle(column[i])).sort((a, b) => a - b);
  const near = (row: number) => {
    if (!rtLine || gaps.length === 0) return '';
    const pitch = gaps[Math.floor(gaps.length / 3)], at = middle(rtLine) + pitch * row;
    const l = column.find((x) => x !== rtLine && Math.abs(middle(x) - at) < pitch * 0.4);
    return l ? asPlace(l.text) : '';
  };
  const street = place(addressLabel) || near(-1);
  const village = place(villageLabel) || near(1);
  const district = place(districtLabel) || near(2);
  const rt = /(\d{1,3})\s*\/\s*(\d{1,3})/.exec(rtLine?.text ?? valueOf(lines, rtLabel));
  return {
    nik: nikLine ? nikIn(nikLine.text) : '', name, occupation,
    address: [street, street && rt ? `RT ${rt[1]} RW ${rt[2]}` : ''].filter(Boolean).join(' '),
    village,
    // Never the same line twice: better empty than wrong.
    district: district === village && !lines.some((l) => districtLabel.test(l.text)) ? '' : district,
  };
}

/** Whether two names are the same as far as spelling marks go. */
export const sameName = (a: string, b: string) => a.toUpperCase().replace(/[^A-Z]/g, '') === b.toUpperCase().replace(/[^A-Z]/g, '');

/** How many digits of two NIK differ (16 when one is missing). */
export const nikDistance = (a: string, b: string) => a.length !== 16 || b.length !== 16 ? 16 : [...a].filter((digit, i) => digit !== b[i]).length;

/** The KTP of the person with this NIK, else the only one; undefined when it cannot be told whose is whose. */
export function ktpOf(texts: KtpText[], nik?: string): KtpText | undefined {
  if (nik && texts.length > 0) return texts.reduce((a, b) => nikDistance(a.nik, nik) <= nikDistance(b.nik, nik) ? a : b);
  return texts.length === 1 ? texts[0] : undefined;
}

/** Farmer or not by the photo of the recipient's KTP; null when it does not tell, or the card may be someone else's. */
export function recipientFarmer(texts: KtpText[], nik: string | undefined, represented: boolean): boolean | null {
  const ktp = ktpOf(texts, nik);
  if (!ktp) return null;
  // Two cards on one photo: only the recipient's own counts.
  if (represented && (!nik || !ktp.nik)) return null;
  if (nik && ktp.nik && nikDistance(ktp.nik, nik) > 2) return null;
  return farmerOf(ktp.occupation);
}
