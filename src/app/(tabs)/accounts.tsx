import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { restoreAccount } from '@/data/repo';
import { totalAssets, totalsByAccountType } from '@/lib/calc';
import { nextPayment } from '@/lib/cardBilling';
import { today } from '@/lib/date';
import { balanceCheckReason } from '@/lib/tasks';
import { loanSummary } from '@/lib/loan';
import { formatYen } from '@/lib/money';
import { ACCOUNT_TYPES, PAYMENT_METHOD_KINDS, paymentMethodKindLabel } from '@/lib/defaults';
import { Amount, Card, Empty, Fab, IconBadge, Row, Screen, SectionTitle, TextLink } from '@/ui/components';
import { confirmAsync, notify } from '@/ui/dialog';
import { AssetTrendCard } from '@/ui/AssetTrend';
import { FreeMoneyCard } from '@/ui/FreeMoneyCard';
import { isInvestment } from '@/lib/free';
import { colors, spacing } from '@/ui/theme';

export default function AccountsScreen() {
  const { accounts, allAccounts, paymentMethods, transactions, loans } = useData();
  const archived = allAccounts.filter((a) => a.archived);

  /** 削除した口座を戻す（取引は残っているので、戻すと残高・一覧にまた出る） */
  async function restore(id: string) {
    const account = allAccounts.find((a) => a.id === id);
    if (!account) return;
    const ok = await confirmAsync(
      `「${account.name}」を戻しますか？`,
      `資産の一覧と総資産にまた入ります（残高 ${formatYen(account.balance)}）。`,
    );
    if (!ok) return;
    restoreAccount(id, today());
    notify(
      `「${account.name}」を戻しました`,
      `削除していたあいだの${account.type === 'credit' ? '未払い額' : '残高'}は動いていないので、口座の画面で今の額と合っているか確かめてください。`,
    );
  }
  /** 自動振替を設定したカードの「次回 1/10 ¥5,000（銀行から）」 */
  const billingLine = (id: string) => {
    const account = accounts.find((a) => a.id === id);
    if (!account?.billing) return undefined;
    const next = nextPayment(account.billing, today(), transactions, account.id);
    const from = accounts.find((a) => a.id === account.billing?.fromAccountId);
    const date = `${Number(next.date.slice(5, 7))}/${Number(next.date.slice(8, 10))}`;
    return `次回 ${date} ${formatYen(next.amount)}（${from ? `${from.name}から` : '引き落とし口座なし'}）`;
  };
  const totals = totalsByAccountType(accounts);

  return (
    <View style={styles.flex}>
      <Screen>
        <Card>
          <Text style={styles.label}>総資産</Text>
          <Amount value={totalAssets(accounts)} size={28} />
        </Card>

        {accounts.length > 0 ? <FreeMoneyCard /> : null}

        {accounts.length > 0 ? <AssetTrendCard /> : null}

        {accounts.length === 0 ? <Empty message="右下の＋から口座を追加しましょう" /> : null}

        {ACCOUNT_TYPES.filter((t) => accounts.some((a) => a.type === t.type)).map((t) => (
          <Card key={t.type}>
            <SectionTitle title={t.label} action={<Amount value={totals[t.type] ?? 0} size={15} />} />
            {accounts
              .filter((a) => a.type === t.type)
              .map((a) => (
                <Row
                  key={a.id}
                  onPress={() => router.push({ pathname: '/account/[id]', params: { id: a.id } })}
                  left={<IconBadge icon={t.icon} color={colors.primary} />}
                  title={a.name}
                  subtitle={
                    [
                      billingLine(a.id),
                      isInvestment(a) ? '投資用（自由なお金に入れない）' : null,
                      balanceCheckReason(a, accounts, today()) ? '残高の確認待ち' : null,
                    ]
                      .filter(Boolean)
                      .join('・') || undefined
                  }
                  right={<Amount value={a.balance} color={a.balance < 0 ? colors.expense : colors.text} />}
                />
              ))}
          </Card>
        ))}

        <Text style={styles.hint}>
          証券や暗号資産など値動きがあるものは、口座をタップして現在の評価額に書き換えてください。
        </Text>

        {archived.length > 0 ? (
          <Card>
            <SectionTitle title="削除した口座" />
            <Text style={styles.cardHint}>
              削除した口座は、過去の取引のために残しています。「戻す」で資産の一覧にまた出せます。
            </Text>
            {archived.map((a) => (
              <Row
                key={a.id}
                left={
                  <IconBadge
                    icon={ACCOUNT_TYPES.find((t) => t.type === a.type)?.icon ?? 'wallet'}
                    color={colors.subText}
                  />
                }
                title={a.name}
                subtitle={`${ACCOUNT_TYPES.find((t) => t.type === a.type)?.label ?? ''}・残高 ${formatYen(a.balance)}`}
                onPress={() => restore(a.id)}
                right={<Text style={styles.restore}>戻す</Text>}
              />
            ))}
          </Card>
        ) : null}

        <Card>
          <SectionTitle
            title="借金・貸し借り"
            action={
              <TextLink
                title="＋ 追加"
                onPress={() => router.push({ pathname: '/loan/[id]', params: { id: 'new' } })}
              />
            }
          />
          <Text style={styles.cardHint}>
            元手を借りて運用するときなどの借金です。総資産・月の収支には入れず、残りと返済を別に記録します。
          </Text>
          {loans.length === 0 ? <Empty message="まだ登録されていません" /> : null}
          {loans.map((l) => {
            const s = loanSummary(l);
            return (
              <Row
                key={l.id}
                onPress={() => router.push({ pathname: '/loan/[id]', params: { id: l.id } })}
                left={<IconBadge icon="cash" color={colors.expense} />}
                title={l.name}
                subtitle={`借りた ${formatYen(l.principal)}・返した ${formatYen(s.repaid)}${l.lender ? `・${l.lender}` : ''}`}
                right={<Amount value={-s.remaining} color={s.remaining > 0 ? colors.expense : colors.subText} />}
              />
            );
          })}
        </Card>

        <Card>
          <SectionTitle
            title="支払い方法"
            action={
              <TextLink
                title="＋ 追加"
                onPress={() => router.push({ pathname: '/payment-method/[id]', params: { id: 'new' } })}
              />
            }
          />
          <Text style={styles.cardHint}>
            QUICPay・iD・Olive
            など「何で払ったか」を登録し、引き落とし先の口座に結びつけます。支出の入力やレシートの登録では、ここで登録した支払い方法を選びます。口座間の移動・振込・ATM
            での引き出し・カードの引き落としは、ホームの「⇄ 資金移動」で記録します。
          </Text>
          {paymentMethods.length === 0 ? <Empty message="まだ登録されていません" /> : null}
          {paymentMethods.map((m) => {
            const account = accounts.find((a) => a.id === m.accountId);
            return (
              <Row
                key={m.id}
                onPress={() => router.push({ pathname: '/payment-method/[id]', params: { id: m.id } })}
                left={
                  <IconBadge
                    icon={PAYMENT_METHOD_KINDS.find((k) => k.kind === m.kind)?.icon ?? 'card'}
                    color={colors.transfer}
                  />
                }
                title={m.name}
                subtitle={[
                  paymentMethodKindLabel(m.kind),
                  m.cardLast4 ? `末尾 ${m.cardLast4}` : null,
                  account ? `→ ${account.name}` : '→ 口座未設定',
                ]
                  .filter(Boolean)
                  .join('・')}
              />
            );
          })}
        </Card>
      </Screen>
      <Fab onPress={() => router.push({ pathname: '/account/[id]', params: { id: 'new' } })} label="口座を追加" />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  label: { fontSize: 13, color: colors.subText },
  hint: { fontSize: 12, color: colors.subText, paddingHorizontal: spacing.xs },
  cardHint: { fontSize: 12, color: colors.subText, lineHeight: 18 },
  restore: { fontSize: 14, color: colors.primary, fontWeight: '600' },
});
