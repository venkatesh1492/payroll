const D = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]];
const P = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]];

export function verhoeffOk(num: string) {
  let c = 0;
  [...num].reverse().forEach((ch, i) => { c = D[c][P[i % 8][Number(ch)]]; });
  return c === 0;
}
export const checkPan = (v: string) => (!v || /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v) ? null : "PAN must be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F).");
export const checkIfsc = (v: string) => (!v || /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v) ? null : "IFSC must be 11 characters: 4 letters, 0, then 6 letters/digits.");
export const checkAccount = (v: string) => (!v || /^[0-9]{9,18}$/.test(v) ? null : "Bank account number must be 9-18 digits.");
export const checkUan = (v: string) => (!v || /^[0-9]{12}$/.test(v) ? null : "UAN must be 12 digits.");
export const checkEsi = (v: string) => (!v || /^([0-9]{10}|[0-9]{17})$/.test(v) ? null : "ESI IP number must be 10 or 17 digits.");
export function checkAadhaar(v: string) {
  if (!v) return null;
  if (!/^[2-9][0-9]{11}$/.test(v)) return "Aadhaar must be 12 digits and cannot start with 0 or 1.";
  return verhoeffOk(v) ? null : "Aadhaar checksum is invalid - check for a typing error.";
}
