import { router } from 'expo-router';
import { StyleSheet, Text } from 'react-native';

import { useData } from '@/data/DataProvider';
import { savePaymentMethod } from '@/data/repo';
import { Card, Chip, ChipRow, TextLink } from './components';
import { colors } from './theme';

/**
 * カードの下4桁が分かったのに、どの支払い方法にも登録されていないとき、支払い方法を選んでもらって登録する。
 * 登録済み・番号なしのときは何も表示しない。
 */
export function CardRegisterPrompt({ last4, onRegistered }: { last4: string | null; onRegistered: () => void }) {
  const { paymentMethods } = useData();
  if (!last4 || paymentMethods.some((m) => m.cardLast4 === last4)) return null;
  const cards = paymentMethods.filter((m) => m.kind !== 'cash');
  return (
    <Card>
      <Text style={styles.title}>カード 末尾 {last4} はどの支払い方法ですか？</Text>
      <Text style={styles.hint}>
        選ぶとその支払い方法にこの番号を登録し、次からは自動で選びます（資産タブの支払い方法で変えられます）。
      </Text>
      <ChipRow>
        {cards.map((m) => (
          <Chip
            key={m.id}
            label={m.name}
            selected={false}
            onPress={() => {
              savePaymentMethod({ ...m, cardLast4: last4 });
              onRegistered();
            }}
          />
        ))}
      </ChipRow>
      <TextLink
        title="＋ 新しい支払い方法として追加"
        onPress={() => router.push({ pathname: '/payment-method/[id]', params: { id: 'new', last4 } })}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 16, fontWeight: '700', color: colors.text },
  hint: { fontSize: 13, color: colors.subText, lineHeight: 19 },
});
