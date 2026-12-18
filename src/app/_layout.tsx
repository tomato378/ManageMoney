import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { DataProvider } from '@/data/DataProvider';
import { colors } from '@/ui/theme';

export default function RootLayout() {
  return (
    <DataProvider>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.card },
          headerTintColor: colors.text,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="transaction/[id]" options={{ title: '取引' }} />
        <Stack.Screen name="advance/[id]" options={{ title: '立替の回収・精算' }} />
        <Stack.Screen name="import" options={{ title: '明細の取り込み（CSV）' }} />
        <Stack.Screen name="sync" options={{ title: '別の端末と同期' }} />
        <Stack.Screen name="unfilled" options={{ title: 'あとで記入' }} />
        <Stack.Screen name="quick-add" options={{ title: 'クイック入力' }} />
        <Stack.Screen name="account/[id]" options={{ title: '口座' }} />
        <Stack.Screen name="payment-method/[id]" options={{ title: '支払い方法' }} />
        <Stack.Screen name="category/[id]" options={{ title: 'カテゴリ' }} />
        <Stack.Screen name="budget/[id]" options={{ title: '予算' }} />
        <Stack.Screen name="goal/[id]" options={{ title: '目標' }} />
        <Stack.Screen name="subscription/[id]" options={{ title: '定期の支払い' }} />
        <Stack.Screen name="loan/[id]" options={{ title: '借金' }} />
        <Stack.Screen name="reserve/[id]" options={{ title: '取り置き' }} />
        <Stack.Screen name="receipt" options={{ title: 'レシートを読み取る' }} />
        <Stack.Screen name="inbox/index" options={{ title: '未登録のレシート' }} />
        <Stack.Screen name="capture" options={{ headerShown: false }} />
        <Stack.Screen name="inbox/[id]" options={{ title: '未登録のレシート' }} />
      </Stack>
    </DataProvider>
  );
}
