import { StyleSheet, Text, View } from 'react-native';

import { useData } from '@/data/DataProvider';
import { legEffects, type LegEffect } from '@/lib/balanceEffect';
import type { TransactionInput } from '@/types';
import { Chip } from './components';
import { colors, spacing } from './theme';

type Draft = Pick<TransactionInput, 'kind' | 'amount' | 'accountId' | 'toAccountId' | 'date' | 'auto'> & {
  createdAt?: number;
};

function short(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

/** 「残高を入力したあとの支払い」を選べる（基準日と同じ日付で、支払い済みのカードの期間ではない）か */
function canChooseAfterCheck(leg: LegEffect): boolean {
  return leg.sameDay && !(leg.card?.settled && !leg.card.hasAuto);
}

/** 選ばれていないときの「残高を入力したあとの支払い」か（残高を入れたあとに記録したか） */
export function defaultAfterCheck(legs: LegEffect[]): boolean {
  const leg = legs.find(canChooseAfterCheck);
  return leg ? leg.moves : true;
}

/**
 * 取引の入力欄の下に、口座の残高がいつ・どう動くかを出す。
 * - 残高の基準日より前の日付なら「記録のみ（残高は動かさない）」
 * - 基準日と同じ日付なら「残高を入力したあとの支払い」を選べる
 * - カード払いなら、引き落とす日と口座（引き落とし済みの期間なら、その引き落とし額に足す）
 */
export function BalanceEffectNote({
  draft,
  afterCheck,
  onChangeAfterCheck,
}: {
  draft: Draft;
  /** null なら残高を入れたあとに記録したかどうかで決める */
  afterCheck: boolean | null;
  onChangeAfterCheck: (value: boolean) => void;
}) {
  const { allAccounts, transactions } = useData();
  // 金額が未入力でも、どの口座がどう動くかは出す
  const tx = { ...draft, amount: draft.amount || 1 };
  const data = { accounts: allAccounts, transactions };
  const autoValue = defaultAfterCheck(legEffects(data, tx));
  const chosen = afterCheck ?? autoValue;
  const legs = legEffects(data, { ...tx, afterBalanceCheck: afterCheck });
  const name = (id: string) => allAccounts.find((a) => a.id === id)?.name ?? '?';
  const sameDayLeg = legs.find(canChooseAfterCheck);

  const notes: string[] = [];
  for (const leg of legs) {
    const accountName = leg.account?.name ?? '?';
    if (leg.card) {
      const { paymentDate, fromAccountId, settled, hasAuto } = leg.card;
      if (settled && !hasAuto) {
        notes.push(`${accountName}はもう引き落とし済みの期間なので、残高は動かしません（記録とレポートには入ります）`);
      } else if (settled) {
        notes.push(`${short(paymentDate)} の${accountName}の引き落とし額（${name(fromAccountId)}から）に足します`);
      } else {
        notes.push(
          leg.moves
            ? `${accountName}の未払いに足し、${short(paymentDate)} に${name(fromAccountId)}から引き落とします`
            : `${accountName}の未払いは ${short(leg.asOf!)} 時点で入力済みなので動かさず、${short(paymentDate)} に${name(fromAccountId)}から引き落とします`,
        );
      }
    } else if (!leg.moves && leg.asOf) {
      notes.push(
        `${accountName}の残高は ${short(leg.asOf)} 時点で入力済みなので、この取引では動かしません（記録とレポートには入ります）`,
      );
    }
  }
  if (notes.length === 0 && !sameDayLeg) return null;

  return (
    <View style={styles.box}>
      {sameDayLeg ? (
        <View style={styles.choice}>
          <Chip
            label={`${short(draft.date)} に残高を入力したあとの支払い`}
            selected={chosen}
            onPress={() => onChangeAfterCheck(!chosen)}
          />
          <Text style={styles.note}>
            {sameDayLeg.account?.name}の残高を {short(draft.date)} に入力しています。
            {chosen
              ? '入力したあとの支払いとして、残高を動かします。'
              : '入力した残高にもう含まれているので、残高は動かしません。'}
          </Text>
        </View>
      ) : null}
      {notes.map((n) => (
        <Text key={n} style={styles.note}>
          ・{n}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: 8,
    backgroundColor: colors.background,
  },
  choice: { gap: spacing.xs, alignItems: 'flex-start' },
  note: { fontSize: 12, color: colors.subText, lineHeight: 18 },
});
