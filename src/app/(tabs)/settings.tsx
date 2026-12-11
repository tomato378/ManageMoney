import { router } from 'expo-router';
import { StyleSheet, Text } from 'react-native';

import { useData } from '@/data/DataProvider';
import { updateSettings } from '@/data/repo';
import { DEFAULT_SPECIAL_THRESHOLD } from '@/lib/defaults';
import { formatYen } from '@/lib/money';
import type { CategoryKind } from '@/types';
import { BackupCard } from '@/ui/BackupCard';
import { Button, Card, Chip, ChipRow, IconBadge, Row, Screen, SectionTitle, TextLink } from '@/ui/components';
import { notify } from '@/ui/dialog';
import { SyncCard } from '@/ui/SyncCard';
import { colors } from '@/ui/theme';

const MAX_QUICK_BUTTONS = 4;
/** 「特別な支出・収入」の候補にする金額の選択肢 */
const SPECIAL_THRESHOLDS = [10000, 20000, 30000, 50000, 100000];

export default function SettingsScreen() {
  const { categories, paymentMethods, settings } = useData();
  const expenseCategories = categories.filter((c) => c.kind === 'expense');

  function toggleQuickCategory(id: string) {
    const current = settings.quickCategoryIds;
    if (current.includes(id)) {
      updateSettings({ quickCategoryIds: current.filter((c) => c !== id) });
    } else if (current.length >= MAX_QUICK_BUTTONS) {
      notify(`クイック入力に置けるのは${MAX_QUICK_BUTTONS}つまでです`, 'どれかを外してから選んでください');
    } else {
      updateSettings({ quickCategoryIds: [...current, id] });
    }
  }

  return (
    <Screen>
      <SyncCard />
      <Card>
        <SectionTitle title="明細の取り込み（CSV）" />
        <Text style={styles.importHint}>
          銀行の入出金明細やクレジットカードの利用明細の CSV（ネットバンキング・Web
          明細からダウンロードしたもの）から、取引をまとめて登録します。
        </Text>
        <Button title="明細 CSV を取り込む" variant="secondary" onPress={() => router.push('/import')} />
        <Text style={styles.caption}>
          この額以上の支出・収入は、取り込むときに「特別にする」（普段の収支に入れない）を出します。
        </Text>
        <ChipRow>
          {SPECIAL_THRESHOLDS.map((amount) => (
            <Chip
              key={amount}
              label={`${formatYen(amount)} 以上`}
              selected={(settings.specialThreshold ?? DEFAULT_SPECIAL_THRESHOLD) === amount}
              onPress={() => updateSettings({ specialThreshold: amount })}
            />
          ))}
        </ChipRow>
      </Card>
      <BackupCard />

      <Card>
        <SectionTitle title="ホームのクイック入力ボタン" />
        <Text style={styles.caption}>
          ホーム画面のボタンに出す支出カテゴリ（{settings.quickCategoryIds.length}/{MAX_QUICK_BUTTONS}
          ）。押すとそのカテゴリを選んだ状態で入力画面が開きます。
        </Text>
        <ChipRow>
          {expenseCategories.map((c) => (
            <Chip
              key={c.id}
              label={c.name}
              icon={c.icon}
              color={c.color}
              selected={settings.quickCategoryIds.includes(c.id)}
              onPress={() => toggleQuickCategory(c.id)}
            />
          ))}
        </ChipRow>
      </Card>

      <Card>
        <SectionTitle title="支出の入力時のデフォルトの支払い方法" />
        <ChipRow>
          <Chip
            label="指定しない"
            selected={settings.defaultPaymentMethodId === null}
            onPress={() => updateSettings({ defaultPaymentMethodId: null })}
          />
          {paymentMethods.map((m) => (
            <Chip
              key={m.id}
              label={m.name}
              selected={m.id === settings.defaultPaymentMethodId}
              onPress={() => updateSettings({ defaultPaymentMethodId: m.id })}
            />
          ))}
        </ChipRow>
      </Card>

      {(['expense', 'income'] as CategoryKind[]).map((kind) => (
        <Card key={kind}>
          <SectionTitle
            title={kind === 'expense' ? '支出カテゴリ' : '収入カテゴリ'}
            action={
              <TextLink
                title="＋ 追加"
                onPress={() => router.push({ pathname: '/category/[id]', params: { id: 'new', kind } })}
              />
            }
          />
          {categories
            .filter((c) => c.kind === kind)
            .map((c) => (
              <Row
                key={c.id}
                left={<IconBadge icon={c.icon} color={c.color} size={30} />}
                title={c.name}
                onPress={() => router.push({ pathname: '/category/[id]', params: { id: c.id } })}
              />
            ))}
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  importHint: { fontSize: 13, color: colors.subText, lineHeight: 19 },
  caption: { fontSize: 13, color: colors.subText, lineHeight: 19 },
});
