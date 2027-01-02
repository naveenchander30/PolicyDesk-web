import { memo, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { useScrollToTop } from "@react-navigation/native";
import { Choices, Empty } from "@/components/list-parts";
import { SearchField } from "@/components/search-field";
import { matchesService } from "@policydesk/shared/services";
import { Loaded, useLoad } from "@/components/load";
import { Text } from "@/components/text";
import { formatRupees } from "@policydesk/shared/money";
import { TEXTS } from "@policydesk/shared/texts";
import { useAppNavigation, useAppRoute } from "@/navigation/routes";
import { COLUMN, EDGE, useColors } from "@/theme";
import { fetchPolicies } from "./policy.queries";
import { RenewalList } from "./renewal-list";
import { policyLabel } from "./policy-label";
import type { Policy, PolicyWithDetails } from "./policy.types";

const FILTERS: { label: string; value: Policy["status"] | "ending" | undefined }[] = [
  { label: "All", value: undefined },
  { label: TEXTS.policyStatus.active, value: "active" },
  { label: TEXTS.policyStatus.inactive, value: "inactive" },
  { label: "Ending", value: "ending" },
];

export default function PolicyListScreen() {
  const navigation = useAppNavigation<"PolicyList">();
  const status = useAppRoute<"PolicyList">().params?.status;

  return (
    <View style={styles.container}>
      <Choices choices={FILTERS} value={status} onChange={(status) => navigation.setParams({ status })} />
      {status === "ending" ? <RenewalList /> : <PolicyList status={status} />}
    </View>
  );
}

function PolicyList({ status }: { status?: Policy["status"] }) {
  const [query, setQuery] = useState("");
  const list = useRef<FlatList<PolicyWithDetails>>(null);
  useScrollToTop(list);
  const load = useLoad(fetchPolicies);
  const colors = useColors();
  return (
    <>
    <SearchField label="Search policies" placeholder="Company, customer ID, name or type" value={query} onChange={setQuery} />
    <Loaded load={load}>
      {(policies) => (
        <FlatList
          ref={list}
          keyboardShouldPersistTaps="handled"
          data={policies.filter((policy) => (!status || policy.status === status) && matchesService(policy, query))}
          keyExtractor={(policy) => policy.id}
          contentContainerStyle={styles.list}
          // The line above the list already shows that it is loading.
          refreshControl={<RefreshControl refreshing={false} onRefresh={load.reload} tintColor={colors.text} />}
          ListEmptyComponent={
            policies.length > 0 ? (
              <Empty text="No policies match this filter" />
            ) : (
              <Empty text="No policies yet" />
            )
          }
          renderItem={({ item }) => <PolicyRow policy={item} />}
        />
      )}
    </Loaded>
    </>
  );
}

const PolicyRow = memo(function PolicyRow({ policy }: { policy: PolicyWithDetails }) {
  const navigation = useAppNavigation<"PolicyList">();
  const colors = useColors();

  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => navigation.navigate("PolicyDetail", { id: policy.id })}
      style={({ pressed }) => [styles.row, { borderBottomColor: colors.rule }, pressed && { backgroundColor: colors.panel }]}
    >
      <View style={styles.facts}>
        <Text variant="name">{policy.clients.name}</Text>
        <Text color="dim">{[policy.clients.customer_id, policy.insurers?.name, policyLabel(policy), formatRupees(policy.premium_amount)].filter(Boolean).join(" · ")}</Text>
      </View>
      <Text variant="quiet" color="dim">{TEXTS.policyStatus[policy.status]}</Text>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1 },
  list: { ...COLUMN, paddingBottom: 96 },
  row: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 14,
    minHeight: 72,
    paddingHorizontal: EDGE,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  facts: { flex: 1, gap: 1 },
});
