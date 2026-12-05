import { StyleSheet, Text } from 'react-native';

import { useData } from '@/data/DataProvider';
import { saveAccount } from '@/data/repo';
import { Card, Chip, ChipRow } from './components';
import { colors } from './theme';

/**
 * カードの下4桁が分かったのに、どの口座にも登録されていないとき、口座を選んでもらって登録する。
 * 登録済み・番号なしのときは何も表示しない。
 */
export function CardRegisterPrompt({ last4, onRegistered }: { last4: string | null; onRegistered: () => void }) {
  const { accounts } = useData();
  if (!last4 || accounts.some((a) => a.cardLast4 === last4)) return null;
  const cards = accounts.filter((a) => a.type !== 'cash');
  return (
    <Card>
      <Text style={styles.title}>カード 末尾 {last4} はどの口座ですか？</Text>
      <Text style={styles.hint}>
        選ぶと口座にこの番号を登録し、次からは自動で選びます（資産タブの口座の編集で変えられます）。
      </Text>
      <ChipRow>
        {cards.map((a) => (
          <Chip
            key={a.id}
            label={a.name}
            selected={false}
            onPress={() => {
              saveAccount({ ...a, cardLast4: last4 });
              onRegistered();
            }}
          />
        ))}
      </ChipRow>
      {cards.length === 0 ? (
        <Text style={styles.hint}>カードの口座がまだありません。資産タブで口座を追加してください。</Text>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 16, fontWeight: '700', color: colors.text },
  hint: { fontSize: 13, color: colors.subText, lineHeight: 19 },
});
