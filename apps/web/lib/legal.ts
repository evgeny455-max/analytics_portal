export interface LegalFinancial {
  year: number;
  revenue_rub: number | null;
  net_profit_rub: number | null;
  revenue_growth_pct: number | null;
  profit_growth_pct: number | null;
  source: string;
}

export interface LegalCourtInfo {
  total_cases: number | null;
  active_cases: number | null;
  as_plaintiff?: number | null;
  as_defendant?: number | null;
  last_case?: string | null;
  last_case_date?: string | null;
  status: string;
}

export interface LegalFsspInfo {
  open_proceedings: number | null;
  status: string;
}

export interface LegalReliability {
  score: number | null;
  label: string;
  financial_risks: string;
  tax_debt: string;
  bank_accounts_blocked: boolean | null;
  bankruptcy: boolean | null;
}

export interface LegalEntity {
  role: string;
  name: string;
  short_name: string;
  status: string;
  inn: string;
  ogrn: string;
  kpp: string;
  okpo?: string;
  registered_at: string;
  okved: string;
  okved_extra?: string[];
  address: string;
  director?: string;
  employees?: number | null;
  financials: LegalFinancial[];
  courts: LegalCourtInfo;
  fssp: LegalFsspInfo;
  reliability: LegalReliability;
}

export interface LegalInfo {
  brand: string;
  updated_at: string;
  source: string;
  source_note?: string;
  brand_note?: string;
  primary_entity?: string;
  entities: LegalEntity[];
}

export function parseLegalInfo(value: string | null | undefined): LegalInfo | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") return null;
    const info = parsed as LegalInfo;
    if (!Array.isArray(info.entities)) return null;
    return info;
  } catch {
    return null;
  }
}
