import { handleDelete, handleGet, handlePut, MAX_DATA_LENGTH, memoryStore } from '../../../api/_syncCore';
import { saveAccount, saveTransaction, seedData, type AppData } from '@/data/state';
import { mergeAppData } from '@/lib/merge';
import {
  decryptSyncData,
  encryptSyncData,
  formatSyncCode,
  generateSyncCode,
  normalizeSyncCode,
  syncId,
} from '@/lib/syncCrypto';
import type { Account, TransactionInput } from '@/types';

describe('同期コードと暗号化', () => {
  it('コードは 26 文字で、区切り・小文字・全角でも読める', () => {
    const code = generateSyncCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{26}$/);
    expect(generateSyncCode()).not.toBe(code);
    expect(normalizeSyncCode(formatSyncCode(code).toLowerCase())).toBe(code);
    expect(normalizeSyncCode(` ${formatSyncCode(code)} `)).toBe(code);
    expect(normalizeSyncCode('ＡＢＣ')).toBeNull();
    expect(normalizeSyncCode(code.slice(0, 25) + '0')).toBeNull();
  });

  it('ID はコードから決まる 64 桁の hex', async () => {
    const code = generateSyncCode();
    expect(await syncId(code)).toMatch(/^[0-9a-f]{64}$/);
    expect(await syncId(code)).toBe(await syncId(code));
    expect(await syncId(generateSyncCode())).not.toBe(await syncId(code));
  });

  it.each([true, false])('暗号化して戻せる（圧縮 %s）。別のコードでは開けない', async (compress) => {
    if (compress && typeof CompressionStream === 'undefined') return;
    const code = generateSyncCode();
    const value = { hello: '家計簿', n: [1, 2, 3] };
    const sealed = await encryptSyncData(code, value, compress);
    expect(sealed).not.toContain('家計簿');
    expect(await decryptSyncData(code, sealed)).toEqual(value);
    await expect(decryptSyncData(generateSyncCode(), sealed)).rejects.toThrow();
  });
});

describe('同期の保存先（サーバーの処理）', () => {
  const id = 'a'.repeat(64);
  const put = (store: ReturnType<typeof memoryStore>, baseRev: number, data: string) =>
    handlePut(store, { id, baseRev, data });

  it('rev が合うときだけ保存し、合わなければ 409 で最新を返す', async () => {
    const store = memoryStore();
    expect((await handleGet(store, new URL(`https://x/api/sync?id=${id}`))).status).toBe(404);
    expect(await (await put(store, 0, 'one')).json()).toEqual({ rev: 1 });
    expect(await (await put(store, 1, 'two')).json()).toEqual({ rev: 2 });
    const conflict = await put(store, 1, 'late');
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ rev: 2, data: 'two' });
    expect(await (await handleGet(store, new URL(`https://x/api/sync?id=${id}`))).json()).toMatchObject({
      rev: 2,
      data: 'two',
    });
    await handleDelete(store, new URL(`https://x/api/sync?id=${id}`));
    expect((await handleGet(store, new URL(`https://x/api/sync?id=${id}`))).status).toBe(404);
  });

  it('おかしな入力は受け付けない', async () => {
    const store = memoryStore();
    expect((await handlePut(store, { id: 'bad', baseRev: 0, data: 'x' })).status).toBe(400);
    expect((await handlePut(store, { id, baseRev: -1, data: 'x' })).status).toBe(400);
    expect((await handlePut(store, { id, baseRev: 0, data: '' })).status).toBe(400);
    expect((await handlePut(store, null)).status).toBe(400);
    expect((await handlePut(store, { id, baseRev: 0, data: 'x'.repeat(MAX_DATA_LENGTH + 1) })).status).toBe(413);
    expect((await handleGet(store, new URL('https://x/api/sync?id=../../etc'))).status).toBe(400);
  });
});

describe('2 つの端末の変更を合わせる', () => {
  const bank: Account = { id: 'bank', name: '銀行', type: 'bank', balance: 10000, sortOrder: 1, archived: false };
  const expense = (amount: number, memo: string): TransactionInput => ({
    kind: 'expense',
    amount,
    categoryId: 'food',
    accountId: 'bank',
    toAccountId: null,
    paymentMethodId: null,
    date: '2026-12-09',
    memo,
  });
  const base: AppData = saveAccount(seedData(), bank);
  const bal = (d: AppData) => d.accounts.find((a) => a.id === 'bank')!.balance;

  it('両方で入れた取引がどちらも残り、残高は両方の分だけ減る', () => {
    const local = saveTransaction(base, null, expense(1000, 'この端末'));
    const remote = saveTransaction(base, null, expense(300, '相手'));
    const merged = mergeAppData(base, local, remote);
    expect(merged.transactions.map((t) => t.memo).sort()).toEqual(['この端末', '相手']);
    expect(bal(merged)).toBe(10000 - 1000 - 300);
  });

  it('片方だけの変更・削除はその側を採る', () => {
    const withTx = saveTransaction(base, null, expense(500, 'ランチ'));
    const tx = withTx.transactions[0];
    // 相手が金額を直し、この端末は何もしていない
    const remote = saveTransaction(withTx, tx, { ...tx, amount: 800 });
    let merged = mergeAppData(withTx, withTx, remote);
    expect(merged.transactions[0].amount).toBe(800);
    expect(bal(merged)).toBe(10000 - 800);
    // この端末で消し、相手は何もしていない
    const local = { ...withTx, transactions: [], accounts: base.accounts };
    merged = mergeAppData(withTx, local, withTx);
    expect(merged.transactions).toHaveLength(0);
  });

  it('両方が同じ記録を変えたら、この端末の方を採る。設定の「不要」は両方を合わせる', () => {
    const renamedHere = { ...base, accounts: base.accounts.map((a) => (a.id === 'bank' ? { ...a, name: 'ここ' } : a)) };
    const renamedThere = {
      ...base,
      accounts: base.accounts.map((a) => (a.id === 'bank' ? { ...a, name: 'あっち' } : a)),
    };
    const local = { ...renamedHere, settings: { ...base.settings, dismissedTaskIds: ['a'] } };
    const remote = { ...renamedThere, settings: { ...base.settings, dismissedTaskIds: ['b'] } };
    const merged = mergeAppData(base, local, remote);
    expect(merged.accounts.find((a) => a.id === 'bank')!.name).toBe('ここ');
    expect(merged.settings.dismissedTaskIds.sort()).toEqual(['a', 'b']);
  });

  it('両方の端末で作った同じ支払日の自動引き落としは 1 つにする', () => {
    const card: Account = { id: 'card', name: 'カード', type: 'credit', balance: -3000, sortOrder: 2, archived: false };
    const start = saveAccount(base, card);
    const auto = (memo: string, now: number) =>
      saveTransaction(
        start,
        null,
        {
          kind: 'transfer',
          amount: 3000,
          categoryId: null,
          accountId: 'bank',
          toAccountId: 'card',
          paymentMethodId: null,
          date: '2026-12-10',
          memo,
          auto: { type: 'cardPayment', cardAccountId: 'card', paymentDate: '2026-12-10' },
        },
        now,
      );
    const merged = mergeAppData(start, auto('この端末', 2), auto('相手', 1));
    expect(merged.transactions).toHaveLength(1);
    expect(merged.transactions[0].memo).toBe('相手');
    expect(bal(merged)).toBe(10000 - 3000);
    expect(merged.accounts.find((a) => a.id === 'card')!.balance).toBe(0);
  });
});
