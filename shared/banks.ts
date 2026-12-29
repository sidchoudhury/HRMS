// Banks an employee's salary account can be held with. The ERP Bank master lists the COMPANY's own accounts, so it cannot
// limit where employees bank. This is a reference list of common Indian banks with their IFSC prefixes (the first four
// letters of an IFSC), used to suggest the bank from the IFSC. Any other bank (co-operative, regional rural, …) can be typed.
export interface BankRef { name: string; ifsc: string }

export const INDIAN_BANKS: BankRef[] = [
  // public sector
  { name: 'State Bank of India', ifsc: 'SBIN' }, { name: 'Punjab National Bank', ifsc: 'PUNB' }, { name: 'Bank of Baroda', ifsc: 'BARB' },
  { name: 'Canara Bank', ifsc: 'CNRB' }, { name: 'Union Bank of India', ifsc: 'UBIN' }, { name: 'Bank of India', ifsc: 'BKID' },
  { name: 'Indian Overseas Bank', ifsc: 'IOBA' }, { name: 'Indian Bank', ifsc: 'IDIB' }, { name: 'Central Bank of India', ifsc: 'CBIN' },
  { name: 'UCO Bank', ifsc: 'UCBA' }, { name: 'Bank of Maharashtra', ifsc: 'MAHB' }, { name: 'Punjab & Sind Bank', ifsc: 'PSIB' },
  // private sector
  { name: 'HDFC Bank', ifsc: 'HDFC' }, { name: 'ICICI Bank', ifsc: 'ICIC' }, { name: 'Axis Bank', ifsc: 'UTIB' },
  { name: 'Kotak Mahindra Bank', ifsc: 'KKBK' }, { name: 'IndusInd Bank', ifsc: 'INDB' }, { name: 'Yes Bank', ifsc: 'YESB' },
  { name: 'IDFC FIRST Bank', ifsc: 'IDFB' }, { name: 'IDBI Bank', ifsc: 'IBKL' }, { name: 'Federal Bank', ifsc: 'FDRL' },
  { name: 'South Indian Bank', ifsc: 'SIBL' }, { name: 'Karnataka Bank', ifsc: 'KARB' }, { name: 'Karur Vysya Bank', ifsc: 'KVBL' },
  { name: 'City Union Bank', ifsc: 'CIUB' }, { name: 'Tamilnad Mercantile Bank', ifsc: 'TMBL' }, { name: 'DCB Bank', ifsc: 'DCBL' },
  { name: 'RBL Bank', ifsc: 'RATN' }, { name: 'Bandhan Bank', ifsc: 'BDBL' }, { name: 'CSB Bank', ifsc: 'CSBK' },
  { name: 'Dhanlaxmi Bank', ifsc: 'DLXB' }, { name: 'Jammu & Kashmir Bank', ifsc: 'JAKA' }, { name: 'Nainital Bank', ifsc: 'NTBL' },
  // small finance and payments banks
  { name: 'AU Small Finance Bank', ifsc: 'AUBL' }, { name: 'Equitas Small Finance Bank', ifsc: 'ESFB' }, { name: 'Ujjivan Small Finance Bank', ifsc: 'UJVN' },
  { name: 'Jana Small Finance Bank', ifsc: 'JSFB' }, { name: 'Suryoday Small Finance Bank', ifsc: 'SURY' }, { name: 'ESAF Small Finance Bank', ifsc: 'ESMF' },
  { name: 'Utkarsh Small Finance Bank', ifsc: 'UTKS' }, { name: 'India Post Payments Bank', ifsc: 'IPOS' }, { name: 'Airtel Payments Bank', ifsc: 'AIRP' },
  { name: 'Fino Payments Bank', ifsc: 'FINO' }, { name: 'Paytm Payments Bank', ifsc: 'PYTM' },
  // foreign banks with retail accounts in India
  { name: 'Standard Chartered Bank', ifsc: 'SCBL' }, { name: 'HSBC', ifsc: 'HSBC' }, { name: 'DBS Bank India', ifsc: 'DBSS' }, { name: 'Deutsche Bank', ifsc: 'DEUT' },
];

export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const BANK_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 &.,'()/-]{1,79}$/;

/** The bank an IFSC normally belongs to, or null. Regional rural banks use their sponsor bank's prefix, so this is a suggestion only. */
export function bankFromIfsc(ifsc: string): string | null {
  const v = ifsc.trim().toUpperCase();
  if (!IFSC_RE.test(v)) return null;
  return INDIAN_BANKS.find((b) => b.ifsc === v.slice(0, 4))?.name ?? null;
}

/** Reference banks merged with names from the ERP Bank master, de-duplicated (case-insensitive) and sorted. */
export function bankOptions(extra: string[] = []): string[] {
  const seen = new Map<string, string>();
  for (const n of [...INDIAN_BANKS.map((b) => b.name), ...extra]) { const k = n.trim().toLowerCase(); if (k && !seen.has(k)) seen.set(k, n.trim()); }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}
