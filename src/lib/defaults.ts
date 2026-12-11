import type { Account, AccountType, AppSettings, Category, PaymentMethod, PaymentMethodKind } from '@/types';

/** 「不明」カテゴリ（何に使ったかわからない支出：残高の差額や、明細で思い出せない行） */
export const UNKNOWN_CATEGORY_ID = 'unknown';

/** 「あとで記入」カテゴリ（明細から取り込んで、何に使ったか・何のお金かをまだ書いていない取引） */
export const UNFILLED_CATEGORY_ID = 'unfilled';
export const UNFILLED_INCOME_CATEGORY_ID = 'unfilled-income';

/** 消せないカテゴリ（取り込みや残高の確認で使う） */
export const BUILTIN_CATEGORY_IDS = [UNKNOWN_CATEGORY_ID, UNFILLED_CATEGORY_ID, UNFILLED_INCOME_CATEGORY_ID];

export function isUnfilled(categoryId: string | null | undefined): boolean {
  return categoryId === UNFILLED_CATEGORY_ID || categoryId === UNFILLED_INCOME_CATEGORY_ID;
}

/** 初回ログイン時に作るカテゴリ。ID を固定して二重作成を防ぐ */
export const DEFAULT_CATEGORIES: Category[] = [
  { id: 'food', name: '食費', kind: 'expense', icon: 'restaurant', color: '#F97316', sortOrder: 0 },
  { id: 'daily', name: '日用品', kind: 'expense', icon: 'cart', color: '#EAB308', sortOrder: 1 },
  { id: 'transport', name: '交通', kind: 'expense', icon: 'train', color: '#3B82F6', sortOrder: 2 },
  { id: 'hobby', name: '娯楽', kind: 'expense', icon: 'game-controller', color: '#EC4899', sortOrder: 3 },
  { id: 'housing', name: '住居', kind: 'expense', icon: 'home', color: '#8B5CF6', sortOrder: 4 },
  { id: 'utility', name: '水道光熱', kind: 'expense', icon: 'flash', color: '#06B6D4', sortOrder: 5 },
  { id: 'phone', name: '通信', kind: 'expense', icon: 'phone-portrait', color: '#6366F1', sortOrder: 6 },
  { id: 'clothes', name: '衣服', kind: 'expense', icon: 'shirt', color: '#14B8A6', sortOrder: 7 },
  { id: 'medical', name: '医療', kind: 'expense', icon: 'medkit', color: '#EF4444', sortOrder: 8 },
  { id: 'other-expense', name: 'その他', kind: 'expense', icon: 'ellipsis-horizontal', color: '#6B7280', sortOrder: 9 },
  { id: UNKNOWN_CATEGORY_ID, name: '不明', kind: 'expense', icon: 'help-circle', color: '#9CA3AF', sortOrder: 10 },
  { id: UNFILLED_CATEGORY_ID, name: 'あとで記入', kind: 'expense', icon: 'create', color: '#CBD5E1', sortOrder: 11 },
  { id: 'salary', name: '給与', kind: 'income', icon: 'cash', color: '#16A34A', sortOrder: 0 },
  { id: 'side-job', name: '副業', kind: 'income', icon: 'briefcase', color: '#0EA5E9', sortOrder: 1 },
  { id: 'other-income', name: 'その他収入', kind: 'income', icon: 'gift', color: '#84CC16', sortOrder: 2 },
  {
    id: UNFILLED_INCOME_CATEGORY_ID,
    name: 'あとで記入',
    kind: 'income',
    icon: 'create',
    color: '#CBD5E1',
    sortOrder: 3,
  },
];

export const DEFAULT_ACCOUNT: Account = {
  id: 'cash',
  name: '財布',
  type: 'cash',
  balance: 0,
  sortOrder: 0,
  archived: false,
};

/** 初めて開いたときの支払い方法：「現金」→ 財布 */
export const DEFAULT_PAYMENT_METHOD: PaymentMethod = {
  id: 'cash',
  name: '現金',
  kind: 'cash',
  brand: null,
  accountId: DEFAULT_ACCOUNT.id,
  cardLast4: null,
  sortOrder: 0,
  archived: false,
};

export const DEFAULT_SETTINGS: AppSettings = {
  quickCategoryIds: ['food', 'daily', 'transport', 'hobby'],
  defaultPaymentMethodId: DEFAULT_PAYMENT_METHOD.id,
  dismissedTaskIds: [],
  specialThreshold: 30000,
};

/** 明細の取り込みで「特別な支出・収入」の候補にする金額の既定値 */
export const DEFAULT_SPECIAL_THRESHOLD = 30000;

export const PAYMENT_METHOD_KINDS: { kind: PaymentMethodKind; label: string; icon: string }[] = [
  { kind: 'credit', label: 'クレジットカード', icon: 'card' },
  { kind: 'touch', label: 'タッチ決済・電子マネー', icon: 'phone-portrait' },
  { kind: 'qr', label: 'QR 決済', icon: 'qr-code' },
  { kind: 'debit', label: 'デビット', icon: 'card-outline' },
  { kind: 'cash', label: '現金', icon: 'wallet' },
  { kind: 'other', label: 'その他', icon: 'ellipsis-horizontal' },
];

export function paymentMethodKindLabel(kind: PaymentMethodKind): string {
  return PAYMENT_METHOD_KINDS.find((k) => k.kind === kind)?.label ?? kind;
}

/** 支払い方法の画面で選べるブランド（名前の候補にもなる） */
export const PAYMENT_BRANDS: { brand: string; kind: PaymentMethodKind }[] = [
  { brand: 'iD', kind: 'touch' },
  { brand: 'QUICPay', kind: 'touch' },
  { brand: 'Olive', kind: 'credit' },
  { brand: 'Suica', kind: 'touch' },
  { brand: 'PASMO', kind: 'touch' },
  { brand: 'ICOCA', kind: 'touch' },
  { brand: 'nanaco', kind: 'touch' },
  { brand: 'WAON', kind: 'touch' },
  { brand: '楽天Edy', kind: 'touch' },
  { brand: 'PayPay', kind: 'qr' },
  { brand: '楽天ペイ', kind: 'qr' },
  { brand: 'd払い', kind: 'qr' },
  { brand: 'au PAY', kind: 'qr' },
  { brand: 'メルペイ', kind: 'qr' },
];

export const ACCOUNT_TYPES: { type: AccountType; label: string; icon: string }[] = [
  { type: 'bank', label: '銀行', icon: 'business' },
  { type: 'cash', label: '現金', icon: 'wallet' },
  { type: 'securities', label: '証券', icon: 'trending-up' },
  { type: 'crypto', label: '暗号資産', icon: 'logo-bitcoin' },
  { type: 'credit', label: 'クレカ', icon: 'card' },
  { type: 'other', label: 'その他', icon: 'cube' },
];

export function accountTypeLabel(type: AccountType): string {
  return ACCOUNT_TYPES.find((t) => t.type === type)?.label ?? type;
}

export const CATEGORY_COLORS = [
  '#F97316',
  '#EAB308',
  '#84CC16',
  '#16A34A',
  '#14B8A6',
  '#06B6D4',
  '#0EA5E9',
  '#3B82F6',
  '#6366F1',
  '#8B5CF6',
  '#EC4899',
  '#EF4444',
  '#6B7280',
];

export const CATEGORY_ICONS = [
  'restaurant',
  'cafe',
  'beer',
  'cart',
  'basket',
  'train',
  'car',
  'airplane',
  'home',
  'flash',
  'water',
  'phone-portrait',
  'wifi',
  'shirt',
  'cut',
  'medkit',
  'fitness',
  'school',
  'book',
  'game-controller',
  'film',
  'musical-notes',
  'gift',
  'paw',
  'heart',
  'people',
  'cash',
  'briefcase',
  'trending-up',
  'card',
  'receipt',
  'ellipsis-horizontal',
];
