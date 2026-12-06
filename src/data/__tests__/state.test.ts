import type { TransactionInput } from '@/types';
import {
  archiveAccount,
  deleteCategory,
  deleteTransaction,
  saveAccount,
  saveBudget,
  saveTransaction,
  seedData,
  archivePaymentMethod,
  migratePaymentMethods,
  savePaymentMethod,
  settleCardPayments,
  withBillingStart,
  type AppData,
} from '../state';

function withBank(): AppData {
  return saveAccount(seedData(), {
    id: 'bank',
    name: '銀行',
    type: 'bank',
    balance: 100000,
    sortOrder: 1,
    archived: false,
  });
}

const expense: TransactionInput = {
  kind: 'expense',
  amount: 1200,
  categoryId: 'food',
  accountId: 'cash',
  toAccountId: null,
  date: '2026-11-04',
  memo: '',
};

function balance(data: AppData, id: string) {
  return data.accounts.find((a) => a.id === id)?.balance;
}

describe('seedData', () => {
  it('初期カテゴリ・財布・設定がある', () => {
    const data = seedData();
    expect(data.accounts.map((a) => a.id)).toEqual(['cash']);
    expect(data.categories.length).toBeGreaterThan(5);
    expect(data.settings.quickCategoryIds).toEqual(['food', 'daily', 'transport', 'hobby']);
  });

  it('呼ぶたびに別のオブジェクト（既定値を書き換えない）', () => {
    const a = seedData();
    a.settings.quickCategoryIds.push('x');
    expect(seedData().settings.quickCategoryIds).not.toContain('x');
  });
});

describe('取引と口座残高', () => {
  it('保存すると取引が増え、口座残高が減る', () => {
    const data = saveTransaction(withBank(), null, expense, 123);
    expect(data.transactions).toHaveLength(1);
    expect(data.transactions[0]).toMatchObject({ ...expense, createdAt: 123 });
    expect(balance(data, 'cash')).toBe(-1200);
    expect(balance(data, 'bank')).toBe(100000);
  });

  it('編集は差額だけ反映し、ID と作成日時を保つ', () => {
    const created = saveTransaction(withBank(), null, expense, 123);
    const before = created.transactions[0];
    const edited = saveTransaction(created, before, { ...expense, amount: 1500, accountId: 'bank' }, 999);
    expect(edited.transactions).toHaveLength(1);
    expect(edited.transactions[0]).toMatchObject({ id: before.id, createdAt: 123, amount: 1500 });
    expect(balance(edited, 'cash')).toBe(0);
    expect(balance(edited, 'bank')).toBe(98500);
  });

  it('削除すると残高が元に戻る', () => {
    const created = saveTransaction(withBank(), null, expense);
    const deleted = deleteTransaction(created, created.transactions[0]);
    expect(deleted.transactions).toHaveLength(0);
    expect(balance(deleted, 'cash')).toBe(0);
  });

  it('振替は移動元から移動先へ', () => {
    const data = saveTransaction(withBank(), null, {
      ...expense,
      kind: 'transfer',
      amount: 20000,
      categoryId: null,
      accountId: 'bank',
      toAccountId: 'cash',
    });
    expect(balance(data, 'bank')).toBe(80000);
    expect(balance(data, 'cash')).toBe(20000);
  });

  it('アーカイブした口座の残高も正しく戻る', () => {
    const created = saveTransaction(withBank(), null, { ...expense, accountId: 'bank' });
    const archived = archiveAccount(created, 'bank');
    const deleted = deleteTransaction(archived, archived.transactions[0]);
    expect(deleted.accounts.find((a) => a.id === 'bank')).toMatchObject({ archived: true, balance: 100000 });
  });

  it('存在しない口座への増減は無視する', () => {
    const data = saveTransaction(seedData(), null, { ...expense, accountId: 'gone' });
    expect(data.transactions).toHaveLength(1);
    expect(balance(data, 'cash')).toBe(0);
  });

  it('元のデータは書き換えない', () => {
    const original = withBank();
    saveTransaction(original, null, expense);
    expect(original.transactions).toHaveLength(0);
    expect(balance(original, 'cash')).toBe(0);
  });
});

describe('カテゴリと予算', () => {
  it('カテゴリを消すとクイック入力からも外れる', () => {
    const data = deleteCategory(seedData(), 'food');
    expect(data.categories.some((c) => c.id === 'food')).toBe(false);
    expect(data.settings.quickCategoryIds).toEqual(['daily', 'transport', 'hobby']);
  });

  it('予算は対象ごとに1件（上書き）', () => {
    let data = saveBudget(seedData(), null, 50000);
    data = saveBudget(data, null, 60000);
    data = saveBudget(data, 'food', 30000);
    expect(data.budgets).toEqual([
      { id: 'total', categoryId: null, monthlyAmount: 60000 },
      { id: 'food', categoryId: 'food', monthlyAmount: 30000 },
    ]);
  });
});

describe('支払い方法', () => {
  it('初期データに「現金」→ 財布 があり、デフォルトになっている', () => {
    const data = seedData();
    expect(data.paymentMethods).toEqual([
      expect.objectContaining({ id: 'cash', name: '現金', kind: 'cash', accountId: 'cash' }),
    ]);
    expect(data.settings.defaultPaymentMethodId).toBe('cash');
  });

  it('支払い方法で払うと、残高は引き落とし先の口座で動く（カードの未払い）', () => {
    let data = saveAccount(withBank(), {
      id: 'jcb',
      name: 'JCBカード',
      type: 'credit',
      balance: 0,
      sortOrder: 2,
      archived: false,
    });
    data = savePaymentMethod(data, {
      id: 'quic',
      name: 'QUICPay',
      kind: 'touch',
      brand: 'QUICPay',
      accountId: 'jcb',
      cardLast4: null,
      sortOrder: 1,
      archived: false,
    });
    data = saveTransaction(data, null, { ...expense, paymentMethodId: 'quic', accountId: 'jcb' });
    expect(balance(data, 'jcb')).toBe(-1200);
    expect(data.transactions[0].paymentMethodId).toBe('quic');
    // 引き落とし日：銀行 → カード の振替で未払いが 0 に戻る
    data = saveTransaction(data, null, {
      ...expense,
      kind: 'transfer',
      categoryId: null,
      accountId: 'bank',
      toAccountId: 'jcb',
      paymentMethodId: null,
    });
    expect(balance(data, 'jcb')).toBe(0);
    expect(balance(data, 'bank')).toBe(98800);
  });

  it('アーカイブするとデフォルトからも外れる', () => {
    const data = archivePaymentMethod(seedData(), 'cash');
    expect(data.paymentMethods[0].archived).toBe(true);
    expect(data.settings.defaultPaymentMethodId).toBeNull();
  });
});

describe('migratePaymentMethods（支払い方法がなかった頃のデータ）', () => {
  const legacy = () => {
    const { paymentMethods: _pm, settings, ...rest } = seedData();
    const { defaultPaymentMethodId: _d, ...oldSettings } = settings;
    return {
      ...rest,
      accounts: [
        ...rest.accounts,
        {
          id: 'rakuten',
          name: '楽天カード',
          type: 'credit' as const,
          balance: -500,
          sortOrder: 1,
          archived: false,
          cardLast4: '1234',
        },
      ],
      settings: { ...oldSettings, defaultAccountId: 'cash' },
    };
  };

  it('現金と、下4桁を登録していたカードを支払い方法にする', () => {
    const data = migratePaymentMethods(legacy());
    expect(data.paymentMethods).toEqual([
      expect.objectContaining({ name: '現金', kind: 'cash', accountId: 'cash' }),
      expect.objectContaining({ name: '楽天カード', kind: 'credit', accountId: 'rakuten', cardLast4: '1234' }),
    ]);
    expect(data.accounts.some((a) => 'cardLast4' in a)).toBe(false);
    expect(data.accounts.find((a) => a.id === 'rakuten')?.balance).toBe(-500);
  });

  it('デフォルトの口座は、その口座に結びついた支払い方法になる', () => {
    const data = migratePaymentMethods(legacy());
    expect(data.settings).not.toHaveProperty('defaultAccountId');
    expect(data.settings.defaultPaymentMethodId).toBe(data.paymentMethods[0].id);
  });

  it('2 回読み込んでも増えない', () => {
    const once = migratePaymentMethods(legacy());
    expect(migratePaymentMethods(once).paymentMethods).toEqual(once.paymentMethods);
  });
});

describe('settleCardPayments（カードの自動引き落とし）', () => {
  const setup = () => {
    let data = seedData();
    data = saveAccount(data, {
      id: 'bank',
      name: '銀行',
      type: 'bank',
      balance: 100000,
      sortOrder: 1,
      archived: false,
    });
    data = saveAccount(data, {
      id: 'card',
      name: '楽天カード',
      type: 'credit',
      balance: 0,
      sortOrder: 2,
      archived: false,
      // 15日締め・翌月10日払い。12/10 までは処理済み
      billing: withBillingStart(
        { closingDay: 15, paymentDay: 10, paymentMonthOffset: 1, fromAccountId: 'bank' },
        '2026-12-06',
      ),
    });
    // 12/10 は 11/16〜12/15 の期間内、12/20 は次の期間
    data = saveTransaction(data, null, { ...expense, accountId: 'card', amount: 3000, date: '2026-11-20' }, 1);
    data = saveTransaction(data, null, { ...expense, accountId: 'card', amount: 2000, date: '2026-12-10' }, 2);
    data = saveTransaction(data, null, { ...expense, accountId: 'card', amount: 999, date: '2026-12-20' }, 3);
    return data;
  };

  it('設定したときは過去の分をさかのぼらない（今日以前で最後の支払日まで処理済み）', () => {
    expect(setup().accounts.find((a) => a.id === 'card')?.billing?.settledThrough).toBe('2026-11-10');
  });

  it('支払日より前は何もしない', () => {
    const data = setup();
    // 12/10 は 10/16〜11/15 の分（カードの利用なし）なので作らない
    expect(settleCardPayments(data, '2027-01-09').created).toEqual([]);
  });

  it('支払日を過ぎたら、締め日までの分を「銀行 → カード」に振替する', () => {
    const { data, created } = settleCardPayments(setup(), '2027-01-10', 100);
    expect(created).toEqual([
      expect.objectContaining({ cardName: '楽天カード', fromName: '銀行', amount: 5000, date: '2027-01-10' }),
    ]);
    const tx = data.transactions.find((t) => t.id === created[0].transactionId)!;
    expect(tx).toMatchObject({
      kind: 'transfer',
      amount: 5000,
      accountId: 'bank',
      toAccountId: 'card',
      date: '2027-01-10',
      memo: '楽天カード 引き落とし（11/16〜12/15 利用分）',
      auto: { type: 'cardPayment', cardAccountId: 'card', paymentDate: '2027-01-10' },
    });
    expect(balance(data, 'bank')).toBe(95000);
    // 12/16 以降の 999 円は次回の分として残る
    expect(balance(data, 'card')).toBe(-999);
    expect(data.accounts.find((a) => a.id === 'card')?.billing?.settledThrough).toBe('2027-01-10');
  });

  it('何回呼んでも 1 回分だけ', () => {
    const once = settleCardPayments(setup(), '2027-01-10').data;
    const twice = settleCardPayments(once, '2027-01-15');
    expect(twice.created).toEqual([]);
    expect(twice.data.transactions.filter((t) => t.auto)).toHaveLength(1);
  });

  it('しばらく開かなかったら、たまった支払日の分をまとめて作る', () => {
    const { created } = settleCardPayments(setup(), '2027-02-11');
    expect(created.map((c) => [c.date, c.amount])).toEqual([
      ['2027-01-10', 5000],
      ['2027-02-10', 999],
    ]);
  });

  it('引き落とし口座が無いときは作らず、処理済みにもしない', () => {
    const data = archiveAccount(setup(), 'bank');
    const result = settleCardPayments(data, '2027-01-10');
    expect(result.created).toEqual([]);
    expect(result.data.accounts.find((a) => a.id === 'card')?.billing?.settledThrough).toBe('2026-11-10');
  });
});
