import { useNavigation, useRoute } from "@react-navigation/native";
import type { NavigationProp, NavigatorScreenParams, RouteProp } from "@react-navigation/native";
import type { Payment } from "@/features/payments/payment.types";
import type { PaymentView } from "@/features/payments/payment.queries";
import type { Policy } from "@/features/policies/policy.types";

/** The four parts of the app. Everything else opens on top of them. */
export type Tabs = {
  TodayHome: undefined;
  ClientList: undefined;
  PolicyList: { status?: Policy["status"] | "ending" } | undefined;
  PaymentList: { view?: PaymentView } | undefined;
};

export type Screens = {
  Home: NavigatorScreenParams<Tabs> | undefined;
  ClientDetail: { id: string };
  ClientCreate: undefined;
  ClientEdit: { id: string };
  PolicyDetail: { id: string };
  PolicyCreate: { clientId: string } | { renews: string } | undefined;
  PolicyEdit: { id: string };
  PaymentCreate: { policyId: string } | { payment: Payment; client: string } | undefined;
  MessageList: undefined;
  Chat: { id: string };
  TemplateCreate: { conversationId: string; clientId: string };
};

export function useAppNavigation<Name extends keyof (Screens & Tabs)>() {
  return useNavigation<NavigationProp<Screens & Tabs, Name>>();
}

export function useAppRoute<Name extends keyof (Screens & Tabs)>() {
  return useRoute<RouteProp<Screens & Tabs, Name>>();
}
