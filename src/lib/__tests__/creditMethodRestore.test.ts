import { archiveAccount, restoreAccount, saveAccount, savePaymentMethod, seedData } from '@/data/state';
import type { Account } from '@/types';
import { buildTasks } from '../tasks';

const smbc: Account = { id: 'smbc', name: '三井住友銀行', type: 'bank', balance: 4948, sortOrder: 1, archived: false };
const olive: Account = {
  id: 'olive',
  name: 'Olive',
  type: 'credit',
  balance: -21457,
  sortOrder: 2,
  archived: false,
  billing: {
    closingDay: 28,
    paymentDay: 28,
    paymentMonthOffset: 1,
    fromAccountId: 'smbc',
    settledThrough: '2026-08-28',
  },
};
const method = (accountId: string, kind: 'credit' | 'debit' = 'credit') => ({
  id: 'm-olive',
  name: 'Olive',
  kind,
  brand: 'Olive',
  accountId,
  cardLast4: null,
  sortOrder: 1,
  archived: false,
});

describe('クレジットの支払い方法が銀行に結びついているときの注意', () => {
  it('やることに出す（カードの口座・デビットなら出さない）', () => {
    const base = saveAccount(saveAccount(seedData(), smbc), olive);
    const ids = (data: typeof base) => buildTasks(data, '2026-12-11').map((t) => t.id);
    expect(ids(savePaymentMethod(base, method('smbc')))).toContain('setup:credit-method:m-olive');
    const task = buildTasks(savePaymentMethod(base, method('smbc')), '2026-12-11').find(
      (t) => t.id === 'setup:credit-method:m-olive',
    );
    expect(task?.title).toBe('支払い方法「Olive」（クレジット）が三井住友銀行に結びついています');
    expect(task?.href).toBe('/payment-method/m-olive');
    expect(ids(savePaymentMethod(base, method('olive')))).not.toContain('setup:credit-method:m-olive');
    expect(ids(savePaymentMethod(base, method('smbc', 'debit')))).not.toContain('setup:credit-method:m-olive');
  });
});

describe('削除した口座を戻す', () => {
  it('一覧に戻し、残高はそのまま。自動振替は戻した日より前の支払日をさかのぼらない', () => {
    let data = saveAccount(saveAccount(seedData(), smbc), olive);
    data = archiveAccount(data, 'olive');
    expect(data.accounts.find((a) => a.id === 'olive')!.archived).toBe(true);
    data = restoreAccount(data, 'olive', '2026-12-11');
    const restored = data.accounts.find((a) => a.id === 'olive')!;
    expect(restored.archived).toBe(false);
    expect(restored.balance).toBe(-21457);
    expect(restored.billing?.settledThrough).toBe('2026-11-28');
    // 処理済みの位置が戻した日より新しければ、そのまま
    const later = restoreAccount(
      saveAccount(data, {
        ...restored,
        archived: true,
        billing: { ...restored.billing!, settledThrough: '2026-12-28' },
      }),
      'olive',
      '2026-12-11',
    );
    expect(later.accounts.find((a) => a.id === 'olive')!.billing?.settledThrough).toBe('2026-12-28');
  });
});
