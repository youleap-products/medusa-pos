import { Globe } from '@/components/icons/globe';
import { LogOut } from '@/components/icons/log-out';
import { MapPin } from '@/components/icons/map-pin';
import { RotateCcw } from '@/components/icons/rotate-ccw';
import { Store } from '@/components/icons/store';
import { Truck } from '@/components/icons/truck';
import { UserRound } from '@/components/icons/user-round';
import { Zap } from '@/components/icons/zap';
import { Prompt } from '@/components/ui/Prompt';
import { Text } from '@/components/ui/Text';
import { useAuthCtx } from '@/contexts/auth';
import { useClearSettings, useSettings } from '@/contexts/settings';
import { useCaspitConfig } from '@/hooks/useCaspitConfig';
import { usePosLayout } from '@/hooks/usePosLayout';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import React from 'react';
import { ScrollView, TouchableOpacity, useWindowDimensions, View } from 'react-native';

// ─── Layout constants ─────────────────────────────────────────────────────────

const PADDING = 20;
const GAP = 12;

// ─── Per-tile color palette ───────────────────────────────────────────────────

const neutral = { border: '#E6EBF1', bg: '#FFFFFF', iconBg: '#EDF3FF', icon: '#2663EB' };
const danger = { border: '#F0D5D1', bg: '#FFFFFF', iconBg: '#FEF2F2', icon: '#B42318' };
const C = {
  profile: neutral, logout: danger, salesChannel: neutral, region: neutral,
  stockLocation: neutral, terminal: neutral, hardware: neutral, reset: danger,
};

// ─── Tile ─────────────────────────────────────────────────────────────────────

interface TileProps {
  icon: (color: string) => React.ReactNode;
  label: string;
  sublabel?: string;
  badge?: { text: string; variant: 'green' | 'yellow' | 'gray' };
  onPress?: () => void;
  colors: typeof C.profile;
  size: number;
}

function Tile({ icon, label, sublabel, badge, onPress, colors, size }: TileProps) {
  const height = 144;

  const badgeBg =
    badge?.variant === 'green' ? '#DCFCE7' :
    badge?.variant === 'yellow' ? '#FEF3C7' : '#F3F4F6';
  const badgeText =
    badge?.variant === 'green' ? '#15803D' :
    badge?.variant === 'yellow' ? '#B45309' : '#6B7280';

  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : undefined}
      activeOpacity={0.75}
      style={{
        width: size,
        height,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.bg,
        padding: 16,
        justifyContent: 'space-between',
        direction: 'rtl',
      }}
    >
      <View
        style={{
          width: 36,
          height: 36,
          borderRadius: 10,
          backgroundColor: colors.iconBg,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {icon(colors.icon)}
      </View>

      <View>
        <Text style={{ fontSize: 15, fontWeight: '600', color: '#18212F', textAlign: 'right' }} numberOfLines={1}>
          {label}
        </Text>
        {sublabel ? (
          <Text style={{ fontSize: 12, color: '#697586', marginTop: 4, textAlign: 'right' }} numberOfLines={1}>
            {sublabel}
          </Text>
        ) : null}
        {badge ? (
          <View
            style={{
              marginTop: 4,
              alignSelf: 'flex-start',
              borderRadius: 999,
              paddingHorizontal: 6,
              paddingVertical: 2,
              backgroundColor: badgeBg,
            }}
          >
            <Text style={{ fontSize: 11, fontWeight: '600', color: badgeText }}>
              {badge.text}
            </Text>
          </View>
        ) : null}
      </View>
    </TouchableOpacity>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function SettingsScreen() {
  const { width: screenWidth } = useWindowDimensions();
  const layout = usePosLayout();
  const insets = useSafeAreaInsets();
  const available = screenWidth - layout.railWidth - PADDING * 2 - insets.left - insets.right;
  const columns = available >= 880 ? 4 : available >= 570 ? 3 : 2;
  const tileSize = Math.min(260, Math.floor((available - GAP * (columns - 1)) / columns));

  const queryClient = useQueryClient();
  const auth = useAuthCtx();
  const settings = useSettings();
  const clearSettings = useClearSettings();
  const caspitConfig = useCaspitConfig();

  const [isLogoutPromptVisible, setIsLogoutPromptVisible] = React.useState(false);
  const [isResetPromptVisible, setIsResetPromptVisible] = React.useState(false);

  const userEmail = auth.state.status === 'authenticated' ? auth.state.user?.email : null;
  const medusaUrl = auth.state.status === 'authenticated' ? auth.state.medusaUrl : null;
  const terminalId = caspitConfig.data?.terminalId ?? null;
  const isVerified = caspitConfig.data?.verified ?? false;

  const profileSublabel = [userEmail, medusaUrl].filter(Boolean).join(' · ');

  return (
    <>
      <ScrollView
        className="flex-1 bg-pos-canvas"
        contentContainerStyle={{ padding: PADDING, paddingTop: PADDING + insets.top, paddingBottom: 40 + insets.bottom, paddingLeft: PADDING + insets.left, paddingRight: PADDING + insets.right, direction: 'rtl' }}
        showsVerticalScrollIndicator={false}
      >
        <Text accessibilityRole="header" className="mb-6 text-right text-3xl font-bold text-pos-ink">הגדרות</Text>

        {/* ── Account ── */}
        <Text className="mb-3 text-right text-lg font-semibold text-pos-ink">
          חשבון
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GAP, marginBottom: 20 }}>
          <Tile
            icon={(c) => <UserRound size={18} color={c} />}
            label="פרופיל"
            sublabel={profileSublabel || '—'}
            colors={C.profile}
            size={tileSize}
          />
          <Tile
            icon={(c) => <LogOut size={18} color={c} />}
            label="התנתקות"
            sublabel="יציאה מהמערכת"
            onPress={() => setIsLogoutPromptVisible(true)}
            colors={C.logout}
            size={tileSize}
          />
        </View>

        {/* ── Store Setup ── */}
        <Text className="mb-3 text-right text-lg font-semibold text-pos-ink">
          הגדרות חנות
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GAP, marginBottom: 20 }}>
          <Tile
            icon={(c) => <Store size={18} color={c} />}
            label="ערוץ מכירה"
            sublabel={settings.data?.sales_channel?.name ?? '—'}
            onPress={() => router.push('/settings/sales-channel')}
            colors={C.salesChannel}
            size={tileSize}
          />
          <Tile
            icon={(c) => <Globe size={18} color={c} />}
            label="אזור"
            sublabel={settings.data?.region?.name ?? '—'}
            onPress={() => router.push('/settings/region')}
            colors={C.region}
            size={tileSize}
          />
          <Tile
            icon={(c) => <MapPin size={18} color={c} />}
            label="מחסן"
            sublabel={settings.data?.stock_location?.name ?? '—'}
            onPress={() => router.push('/settings/stock-location')}
            colors={C.stockLocation}
            size={tileSize}
          />
          <Tile
            icon={(c) => <Zap size={18} color={c} />}
            label="מסוף תשלום"
            sublabel={terminalId ?? 'לא מוגדר'}
            badge={
              terminalId
                ? { text: isVerified ? 'מאומת' : 'לא מאומת', variant: isVerified ? 'green' : 'yellow' }
                : undefined
            }
            onPress={() => router.push('/settings/terminal')}
            colors={C.terminal}
            size={tileSize}
          />
        </View>

        {/* ── Hardware ── */}
        <Text className="mb-3 text-right text-lg font-semibold text-pos-ink">
          ציוד קופה
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GAP, marginBottom: 20 }}>
          <Tile
            icon={(c) => <Truck size={18} color={c} />}
            label="ציוד קופה"
            sublabel="מדפסת ומגירת מזומן"
            onPress={() => router.push('/settings/hardware')}
            colors={C.hardware}
            size={tileSize}
          />
          {__DEV__ && (
            <Tile
              icon={(c) => <Store size={18} color={c} />}
              label="פתיחת משמרת"
              sublabel="תצוגת פיתוח"
              onPress={() => router.push('/settings/opening-shift')}
              colors={C.hardware}
              size={tileSize}
            />
          )}
        </View>

        {/* ── Danger Zone ── */}
        <Text className="mb-3 text-right text-lg font-semibold text-pos-ink">
          פעולות רגישות
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GAP }}>
          <Tile
            icon={(c) => <RotateCcw size={18} color={c} />}
            label="איפוס הגדרות"
            sublabel="מחיקת הגדרות החנות"
            onPress={() => setIsResetPromptVisible(true)}
            colors={C.reset}
            size={tileSize}
          />
        </View>
      </ScrollView>

      <Prompt
        onSubmit={async () => {
          setIsLogoutPromptVisible(false);
          queryClient.clear();
          router.replace('/login');
          await auth.logout();
        }}
        onClose={() => setIsLogoutPromptVisible(false)}
        submitText="התנתקות"
        cancelText="ביטול"
        title="האם להתנתק מהמערכת?"
        visible={isLogoutPromptVisible}
        showCloseButton={false}
        dismissOnOverlayPress={false}
      />

      <Prompt
        onSubmit={() => {
          setIsResetPromptVisible(false);
          clearSettings.mutate();
        }}
        onClose={() => setIsResetPromptVisible(false)}
        submitText="איפוס"
        cancelText="ביטול"
        title="האם לאפס את כל הגדרות החנות?"
        visible={isResetPromptVisible}
        showCloseButton={false}
        dismissOnOverlayPress={false}
      />
    </>
  );
}
