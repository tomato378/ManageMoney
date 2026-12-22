export type AccountType = 'bank' | 'cash' | 'securities' | 'crypto' | 'credit' | 'other';

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  /** 円。クレジットカードなどの負債はマイナス */
  balance: number;
  sortOrder: number;
  archived: boolean;
  /** 旧データのみ：カード番号の下4桁（今は支払い方法に登録する。読み込み時に支払い方法へ移す） */
  cardLast4?: string | null;
  /** クレジットカードの引き落とし（自動振替）の設定 */
  billing?: CardBilling | null;
  /**
   * 残高の基準日：残高を最後に確認・入力した日（YYYY-MM-DD）。無ければまだ確認していない。
   * 残高はこの日の時点の実際の額で、これより前の日付の取引を後から入れても残高は動かさない
   */
  balanceCheckedAt?: string | null;
  /** 残高を確認・入力した時刻（ミリ秒）。null なら基準日の取引はすべて残高に含まれている（CSV の残高など） */
  balanceCheckedTime?: number | null;
  /** 残高の確認をお願いしたい（残高の無い明細を取り込んだあと） */
  balanceCheckRequested?: boolean;
  /**
   * 投資用など、自由には使えないお金の口座か（true なら「自由に使えるお金」に入れない）。
   * 無い・null のときは種類で決める（証券・暗号資産は投資用、それ以外は自由に使える）
   */
  investment?: boolean | null;
}

/**
 * クレジットカードの締め日・支払日・引き落とし口座。
 * 支払日を過ぎてアプリを開くと、締め日で区切った利用分を「引き落とし口座 → カード」へ自動で振替する。
 */
export interface CardBilling {
  /** 締め日（1〜31。31 は月末） */
  closingDay: number;
  /** 支払日（1〜31。31 は月末） */
  paymentDay: number;
  /** 締め日の何か月後に払うか（1 = 翌月、2 = 翌々月） */
  paymentMonthOffset: 1 | 2;
  /** 引き落とし口座（銀行など） */
  fromAccountId: string;
  /** 処理済みの最後の支払日（YYYY-MM-DD）。これより後の支払日を自動で振替する */
  settledThrough: string;
}

/** 支払い方法の種類 */
export type PaymentMethodKind = 'credit' | 'touch' | 'qr' | 'debit' | 'cash' | 'other';

/**
 * 支払い方法（QUICPay・iD・Olive・現金など、払うときに思い出す「何で払ったか」）。
 * どれも引き落とし先・チャージ元の口座（accountId）に結びつき、残高はその口座で動く。
 */
export interface PaymentMethod {
  id: string;
  name: string;
  kind: PaymentMethodKind;
  /** iD・QUICPay・PayPay・Olive など（任意）。レシートや話した内容から選ぶのに使う */
  brand: string | null;
  /** 引き落とし先・チャージ元の口座 */
  accountId: string | null;
  /** カード番号の下4桁（任意） */
  cardLast4: string | null;
  sortOrder: number;
  archived: boolean;
}

export type CategoryKind = 'income' | 'expense';

export interface Category {
  id: string;
  name: string;
  kind: CategoryKind;
  /** Ionicons のアイコン名 */
  icon: string;
  color: string;
  sortOrder: number;
}

export type TransactionKind = 'income' | 'expense' | 'transfer';

export interface Transaction {
  id: string;
  kind: TransactionKind;
  /** 円（正の整数） */
  amount: number;
  categoryId: string | null;
  /** 収入の入金先 / 支出の支払元 / 振替の移動元 */
  accountId: string | null;
  /** 振替の移動先 */
  toAccountId: string | null;
  /** 支出で使った支払い方法（残高は accountId で動く。古いデータにはない） */
  paymentMethodId?: string | null;
  /** 自動で作った取引の印（カードの引き落としの振替） */
  auto?: { type: 'cardPayment'; cardAccountId: string; paymentDate: string } | null;
  /** 立替（支出だけ）。精算すると家計簿の支出は自分の分（ownAmount）だけになる */
  advance?: Advance | null;
  /**
   * 立替の回収（収入だけ）。家計簿の収入には入れない。
   * split：いくつかの立替をまとめて回収したとき（1 週間分の大学朝食など）、立替ごとの額。advanceId はその最初の立替
   */
  reimbursement?: {
    advanceId: string;
    person: string | null;
    split?: { advanceId: string; amount: number }[] | null;
  } | null;
  /** YYYY-MM-DD */
  date: string;
  memo: string;
  /**
   * 口座の残高の基準日と同じ日付のときだけ使う：残高を入力したあとの支払いか（true なら残高を動かす）。
   * 無ければ、残高を入力したあとに記録したかどうかで決める
   */
  afterBalanceCheck?: boolean | null;
  /** 明細（CSV）から取り込んだときの目印（口座 ID と取引番号など）。同じ行を二重に取り込まないために使う */
  importKey?: string | null;
  /** 定期の支払い（サブスク）として記録した支出：どの定期の支払いの、いつの支払日の分か */
  recurring?: { subscriptionId: string; dueDate: string } | null;
  /**
   * 特別な支出・収入（講座の支払い・旅行・引っ越しなど、毎月の生活とは別のお金）。
   * 口座の残高・総資産には入るが、普段の収支（カテゴリ別・予算・月ごとの収支）には入れない
   */
  special?: boolean;
  /** 借りたお金の入金（収入だけ）：つなぎ先の借金。口座の残高には入るが、家計簿の収入には入れない */
  borrowing?: { loanId: string } | null;
  createdAt: number;
}

export type TransactionInput = Omit<Transaction, 'id' | 'createdAt'>;

/** 立て替えた相手と、回収する予定の額（任意） */
export interface AdvancePerson {
  name: string;
  expected: number | null;
}

/**
 * 立替。口座の残高は全額で動く。精算するまでは家計簿の支出も全額で、
 * 精算すると「立替額 − 回収額」を自分の分として、その取引のカテゴリ・日付で計上する。
 */
export interface Advance {
  people: AdvancePerson[];
  settled: boolean;
  /** 精算したときの自分の分（精算前は null） */
  ownAmount: number | null;
}

/**
 * 定期の支払い（サブスク・会費・家賃など）。支払日を過ぎてアプリを開くと、支出として自動で記録する。
 * 支払い方法・口座は支出の入力と同じ（カードならカードの未払いに入る）。
 */
export interface Subscription {
  id: string;
  name: string;
  amount: number;
  categoryId: string | null;
  paymentMethodId: string | null;
  /** 残高が動く口座（支払い方法を選んだときはその引き落とし先） */
  accountId: string | null;
  cycle: 'monthly' | 'yearly';
  /** 支払日（1〜31。31 や、その月に無い日は月末） */
  day: number;
  /** 年払いの月（1〜12。毎月のときは null） */
  month: number | null;
  /** 記録済みの最後の支払日（YYYY-MM-DD）。これより後の支払日を記録する */
  settledThrough: string;
  /** false なら止めている（解約した） */
  active: boolean;
  sortOrder: number;
}

/**
 * 借金（元手を借りて運用するときなど）。総資産・月の収支には入れず、別に記録する。
 * 返済は「その月の利益 × shareRatio ＋ 利子」。月の利益は自分で入力する。
 */
export interface Loan {
  id: string;
  /** 例「ハネウマの元手」 */
  name: string;
  /** 貸してくれた人（任意） */
  lender: string;
  /** 借りた額 */
  principal: number;
  /** 借りた日（YYYY-MM-DD） */
  startDate: string;
  /** 利益のうち返す割合（0.5 なら半分） */
  shareRatio: number;
  /** 運用する口座（ハネウマなど。任意） */
  accountId: string | null;
  /** 月ごとの利益（手で入力）と利子（決まったら入力） */
  months: LoanMonth[];
  repayments: LoanRepayment[];
  note: string;
  sortOrder: number;
}

export interface LoanMonth {
  /** YYYY-MM */
  month: string;
  /** その月の利益（損失はマイナス） */
  profit: number;
  /** その月の利子（決まっていなければ null） */
  interest: number | null;
}

export interface LoanRepayment {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** 返した額（利子込み） */
  amount: number;
  /** そのうち利子の分 */
  interest: number;
  /** 口座からの支払いとして記録した特別な支出の ID（記録していなければ null） */
  txId: string | null;
}

export interface Budget {
  /** カテゴリ予算は categoryId、全体予算は TOTAL_BUDGET_ID */
  id: string;
  /** null なら全体予算 */
  categoryId: string | null;
  monthlyAmount: number;
}

export interface Goal {
  id: string;
  name: string;
  targetAmount: number;
  /** YYYY-MM-DD */
  targetDate: string | null;
  /** 指定するとその口座の残高を進捗として使う */
  accountId: string | null;
  /** accountId がないときの手入力の現在額 */
  currentAmount: number;
}

/**
 * 取り置き：口座の中にあるが、自由には使わないお金（NISA 用・卒業旅行用・ガジェット用など）。
 * 「自由に使えるお金」から引く。目標額があれば、貯まり具合を出す
 */
export interface Reserve {
  id: string;
  name: string;
  /** 今取り置いている額（円） */
  amount: number;
  /** 貯めたい額。無ければ null（NISA 用など、貯める先が決まっていないもの） */
  targetAmount: number | null;
  /** 期日 YYYY-MM-DD */
  targetDate: string | null;
  sortOrder: number;
}

export interface AppSettings {
  /** ホームのクイック入力ボタンに出す支出カテゴリ（最大4つ） */
  quickCategoryIds: string[];
  /** 支出の入力時に最初から選ばれている支払い方法 */
  defaultPaymentMethodId: string | null;
  /** ホームの「やること」で「不要」にした登録の警告 */
  dismissedTaskIds: string[];
  /** 明細の取り込みで「特別な支出・収入」の候補にする金額（これ以上。古いデータには無い） */
  specialThreshold?: number;
}

export const TOTAL_BUDGET_ID = 'total';
