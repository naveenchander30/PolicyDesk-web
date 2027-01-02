import { type RefObject, useEffect, useRef } from "react";
import { Animated, BackHandler, Easing, Platform, Pressable, StyleSheet, View } from "react-native";
import { Glass } from "@/components/glass";
import { Icon } from "@/components/icon";
import { Text } from "@/components/text";
import { prefersReducedMotion } from "@/lib/motion";
import { COLUMN, EDGE, useColors } from "@/theme";
import { type Tabs, useAppNavigation } from "./routes";

type Form = "ClientCreate" | "PolicyCreate" | "PaymentCreate";

/** What the button adds. On Today it asks. */
const ADDS: Partial<Record<keyof Tabs, { label: string; screen: Form }>> = {
  ClientList: { label: "Add client", screen: "ClientCreate" },
  PolicyList: { label: "Add policy", screen: "PolicyCreate" },
  PaymentList: { label: "Record payment", screen: "PaymentCreate" },
};

const CHOICES: { title: string; detail: string; screen: Form }[] = [
  { title: "Add client", detail: "a name and a phone number", screen: "ClientCreate" },
  { title: "Add policy", detail: "insurance, tickets, visas or passports", screen: "PolicyCreate" },
  { title: "Record payment", detail: "full or part payment", screen: "PaymentCreate" },
];

type Props = {
  tab: keyof Tabs;
  behind: RefObject<View | null>;
  isOpen: boolean;
  onOpen: (isOpen: boolean) => void;
};

/** Floats at the bottom, where the thumb is. On Today the choices rise out of it, over the frosted screen. */
export function AddButton({ tab, behind, isOpen, onOpen }: Props) {
  const navigation = useAppNavigation<"Home">();
  const colors = useColors();
  const adds = ADDS[tab];
  const rise = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!isOpen) return rise.setValue(0);
    Animated.timing(rise, {
      toValue: 1,
      duration: prefersReducedMotion() ? 0 : 320,
      easing: Easing.bezier(0.23, 1, 0.32, 1),
      useNativeDriver: Platform.OS !== "web",
    }).start();
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      onOpen(false);
      return true;
    });
    return () => back.remove();
  }, [isOpen, onOpen, rise]);

  function open(screen: Form) {
    onOpen(false);
    navigation.navigate(screen);
  }

  return (
    <View style={[StyleSheet.absoluteFill, styles.space]}>
      {isOpen ? (
        <>
          <Animated.View style={[StyleSheet.absoluteFill, { opacity: rise }]}>
            <Glass behind={behind} kind="sheet" />
            {/* The button below closes it too, and is the one a screen reader finds. */}
            <Pressable aria-hidden accessible={false} onPress={() => onOpen(false)} style={StyleSheet.absoluteFill} />
          </Animated.View>
          <View style={[styles.choices, { borderBottomColor: colors.text }]}>
            {CHOICES.map(({ title, detail, screen }, i) => (
              <Animated.View
                key={title}
                style={{
                  opacity: rise,
                  // The highest comes from furthest away, so that they open like a fan.
                  transform: [{ translateY: Animated.multiply(Animated.subtract(1, rise), 36 * (CHOICES.length - i)) }],
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={title}
                  accessibilityHint={detail}
                  onPress={() => open(screen)}
                  style={({ pressed }) => [styles.choice, { borderTopColor: colors.text }, pressed && styles.pressed]}
                >
                  <Text variant="heading">{title}</Text>
                  <Text variant="quiet">{detail}</Text>
                </Pressable>
              </Animated.View>
            ))}
          </View>
        </>
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityState={adds ? undefined : { expanded: isOpen }}
        accessibilityLabel={isOpen ? "Close" : (adds?.label ?? "Add")}
        onPress={() => (adds ? open(adds.screen) : onOpen(!isOpen))}
        style={({ pressed }) => [styles.button, pressed && styles.pushed]}
      >
        <Glass behind={behind} kind="button" />
        <Animated.View style={{ transform: [{ rotate: rise.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "45deg"] }) }] }}>
          <Icon name="add" size={24} color={colors.stageText} />
        </Animated.View>
        <Text variant="strong" color="stageText" maxFontSizeMultiplier={1.3}>{isOpen ? "Close" : (adds?.label ?? "Add")}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  space: { justifyContent: "flex-end", pointerEvents: "box-none" },
  choices: { ...COLUMN, paddingHorizontal: EDGE, marginBottom: 20 },
  choice: { minHeight: 82, justifyContent: "center", borderTopWidth: 1.5 },
  pressed: { opacity: 0.5 },
  button: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    justifyContent: "center",
    gap: 11,
    // As wide for every tab, so that it stands still while they change.
    minWidth: 214,
    minHeight: 56,
    marginBottom: 16,
    paddingHorizontal: 20,
    // The edge of the glass, which also sets it apart on a dark page.
    borderWidth: 1,
    borderColor: "rgba(241, 238, 231, 0.32)",
  },
  pushed: { transform: [{ scale: 0.96 }] },
});
