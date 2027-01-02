import { memo, useRef, useState, type ReactNode } from "react";
import { Linking, Pressable, RefreshControl, SectionList, StyleSheet, useWindowDimensions, View } from "react-native";
import { useScrollToTop } from "@react-navigation/native";
import { formatDate, formatDay } from "@policydesk/shared/dates";
import { errorMessage } from "@policydesk/shared/errors";
import { formatRupees } from "@policydesk/shared/money";
import { dueInWords } from "@policydesk/shared/rosette";
import { TEXTS } from "@policydesk/shared/texts";
import { Button } from "@/components/button";
import { GroupHeading } from "@/components/list-parts";
import { Loaded, useLoad } from "@/components/load";
import { Problem } from "@/components/problem";
import { Rosette } from "@/components/rosette";
import { Text } from "@/components/text";
import { MarkPaidButton, type Marking } from "@/features/payments/payment-row";
import { usePaymentChanges } from "@/features/payments/use-payment-changes";
import { useNotificationState } from "@/features/messages/use-notifications";
import { signOut } from "@/lib/sign-out";
import { useAppNavigation } from "@/navigation/routes";
import { COLUMN, EDGE, FONTS, useColors } from "@/theme";
import { Figures } from "./figures";
import { RibbonChart } from "./ribbon-chart";
import { fetchToday, type Today, type TodayRow } from "./today.queries";
import { useNewInstalments } from "./use-new-instalments";

type Group = Today["groups"][number];

const TITLES: Record<Group["key"], string> = { late: "Late", week: "This week", later: "Later" };

export default function TodayScreen() {
  const load = useLoad(fetchToday);
  const instalments = useNewInstalments({ isLoading: load.loading, reload: load.reload });
  const marking = usePaymentChanges();
  const list = useRef<SectionList<TodayRow, Group>>(null);
  // A press on the open tab leads back to the top.
  useScrollToTop({ current: { scrollToTop: () => list.current?.getScrollResponder()?.scrollTo({ y: 0 }) } } as never);
  const colors = useColors();
  const { data } = load;
  const isNew = data?.stats.clients === 0;
  const isComplete = instalments.state === "ready";

  return (
    <View style={styles.container}>
      <SectionList<TodayRow, Group>
        ref={list}
        sections={data?.groups ?? []}
        keyExtractor={({ payment }) => payment.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={styles.content}
        extraData={marking.savingId}
        refreshControl={<RefreshControl refreshing={false} onRefresh={load.reload} tintColor={colors.stageText} />}
        ListHeaderComponent={
          <>
            <Stage data={data} isComplete={isComplete} />
            <Loaded load={load}>
              {({ stats, renewals, today }) => (
                <>
                  {isNew ? <FirstSteps /> : <Figures stats={stats} />}
                  <View style={styles.column}>
                    <NewInstalments {...instalments} />
                    <Renewals renewals={renewals} today={today} onRetry={load.reload} />
                  </View>
                </>
              )}
            </Loaded>
          </>
        }
        ListEmptyComponent={data && !isNew && isComplete ? <NothingDue /> : null}
        ListFooterComponent={<Footer />}
        renderSectionHeader={({ section }) => (
          <View style={styles.column}>
            <GroupHeading title={TITLES[section.key]} fact={formatRupees(section.owed)} />
            {section.data.some(({ grace }) => section.key === "late" && grace) ? (
              <Text variant="small" color="dim" style={styles.help}>{`The days left are a guide. ${TEXTS.grace.help}`}</Text>
            ) : null}
          </View>
        )}
        renderSectionFooter={({ section }) => <More group={section} />}
        renderItem={({ item, section }) => (
          <DueRow row={item} today={data!.today} isLate={section.key === "late"} marking={marking} />
        )}
      />
    </View>
  );
}

/** Says so while the sums of this page are not complete. */
function NewInstalments({ state, created, retry }: ReturnType<typeof useNewInstalments>) {
  if (state === "ready" || state === "asking") return null;
  if (state === "failed") {
    return (
      <View style={styles.problem}>
        <Problem message="New instalments could not be created. Payments may be missing here." onRetry={retry} />
      </View>
    );
  }
  return (
    <View style={styles.problem}>
      {/* Read out once. The count changes too often for that. */}
      <Text accessibilityLiveRegion="polite">
        Creating the new payments of your policies. The sums here are not complete yet.
      </Text>
      <Text color="dim">{`${created.toLocaleString("en-IN")} created so far.`}</Text>
    </View>
  );
}

/** One line about policies that end. Nothing at all when none does. */
function Renewals({ renewals, today, onRetry }: Pick<Today, "renewals" | "today"> & { onRetry: () => void }) {
  const navigation = useAppNavigation<"TodayHome">();
  const colors = useColors();
  if (!renewals) {
    return (
      <View style={styles.problem}>
        <Problem message="Could not look for policies that end." onRetry={onRetry} />
      </View>
    );
  }
  if (renewals.length === 0) return null;

  const ending = renewals.filter(({ expires_on }) => expires_on >= today);
  const ended = renewals.length - ending.length;
  const next = ending.length > 0 ? formatDate(ending[0].expires_on) : "";
  return (
    <View style={[styles.renewals, { borderBottomColor: colors.rule }]}>
      <Text style={styles.name}>
        {ending.length === 1 ? `1 policy ends soon, on ${next}. ` : ""}
        {ending.length > 1 ? `${ending.length} policies end soon, the next on ${next}. ` : ""}
        {ended > 0 ? `${ended} ended without a renewal.` : ""}
      </Text>
      <Button
        title="Renewals"
        onPress={() => navigation.navigate("PolicyList", { status: "ending" })}
        isQuiet
      />
    </View>
  );
}

type StageProps = {
  data?: Today;
  /** Payments may still be missing when it is not. Then nothing here may say that nothing is late or due. */
  isComplete: boolean;
};

/** The dark band goes on below the tabs: what is late in one line, and the days around today. */
function Stage({ data, isComplete }: StageProps) {
  const colors = useColors();
  return (
    <View style={{ backgroundColor: colors.stage }}>
      {/* Pulling the list down must not show the page above the band. */}
      <View style={[styles.above, { backgroundColor: colors.stage }]} />
      <View style={styles.column}>
        <Headline data={data} isComplete={isComplete} />
      </View>
      {data ? <RibbonChart {...data.ribbon} today={data.today} /> : <View style={styles.noRibbon} />}
    </View>
  );
}

function Headline({ data, isComplete }: StageProps) {
  if (!data) return <BigLine text="Today" />;
  if (data.stats.clients === 0) {
    return (
      <>
        <BigLine text="No clients" quiet="yet" />
        <Text color="stageDim" style={styles.sub}>This line swells on the days when money is due.</Text>
      </>
    );
  }

  const late = data.groups.find(({ key }) => key === "late");
  const week = data.groups.find(({ key }) => key === "week");
  const by = formatDay(data.weekEnd);

  return (
    <>
      {late ? <BigLine text={formatRupees(late.owed)} quiet="late" isLate /> : null}
      {!late && isComplete ? <BigLine text="Nothing" quiet="late" /> : null}
      {!late && !isComplete ? <BigLine text="Today" /> : null}
      <Text color="stageDim" style={styles.sub}>
        {late ? `from ${data.lateClients === 1 ? "1 client" : `${data.lateClients.toLocaleString("en-IN")} clients`}.\n` : ""}
        {week ? (
          <>
            <Text color="stageText" style={styles.sum}>{formatRupees(week.owed)}</Text>
            {` ${late ? "more" : "due"} by ${by}.`}
          </>
        ) : isComplete ? (
          `Nothing ${late ? "more " : ""}is due by ${by}.`
        ) : null}
      </Text>
    </>
  );
}

/** One line as large as fits, with its last word in the light weight. */
function BigLine({ text, quiet = "", isLate = false }: { text: string; quiet?: string; isLate?: boolean }) {
  const { width } = useWindowDimensions();
  const letters = text.length + (quiet ? quiet.length + 1 : 0);
  const fontSize = Math.min(60, (Math.min(width, 640) - 2 * EDGE) / (letters * 0.55));

  return (
    <Text
      accessibilityRole="header"
      color="stageText"
      numberOfLines={1}
      // It fills the width already.
      allowFontScaling={false}
      style={[styles.big, { fontSize, lineHeight: fontSize * 1.15, letterSpacing: fontSize * -0.04 }]}
    >
      {text}
      {quiet ? (
        <Text
          color={isLate ? "stageLate" : "stageText"}
          allowFontScaling={false}
          style={[styles.quiet, { fontSize, lineHeight: fontSize * 1.15, letterSpacing: fontSize * -0.03 }]}
        >
          {` ${quiet}`}
        </Text>
      ) : null}
    </Text>
  );
}

function FirstSteps() {
  const navigation = useAppNavigation<"TodayHome">();
  const colors = useColors();
  const step = (title: string, text: string, action?: ReactNode) => (
    <View style={[styles.step, { borderBottomColor: colors.rule }]}>
      <Text variant="name">{title}</Text>
      <Text color="dim">{text}</Text>
      {action}
    </View>
  );

  return (
    <View style={styles.column}>
      <GroupHeading title="Three steps to begin" />
      {step("Name what you sell", "Service types such as Motor, Health or Life. Add them in the PolicyDesk web app.")}
      {step(
        "Add a client",
        "A name and a phone number are enough.",
        <Button title="Add client" onPress={() => navigation.navigate("ClientCreate")} style={styles.stepAction} />,
      )}
      {step(
        "Add their policy and its next payment",
        "Both start from the client's page. The payment then appears here, on the day it is due.",
      )}
    </View>
  );
}

function NothingDue() {
  return (
    <View style={[styles.column, styles.nothing]}>
      <Text variant="heading">Nothing to collect</Text>
      <Text color="dim">No payment is due in the next 30 days. Payments are added from a policy&apos;s page.</Text>
    </View>
  );
}

type RowProps = { row: TodayRow; today: string; isLate: boolean; marking: Marking };

const DueRow = memo(
  function DueRow({ row, today, isLate, marking }: RowProps) {
    const { payment, client, typeName, facts, owed, grace } = row;
    const navigation = useAppNavigation<"TodayHome">();
    const colors = useColors();
    const when = isLate
      ? dueInWords(payment.due_date, today)
      : payment.due_date === today ? "today" : formatDay(payment.due_date!);

    return (
      <View style={styles.column}>
        <View style={[styles.row, { borderBottomColor: colors.rule }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityHint="Opens the client"
            onPress={() => navigation.navigate("ClientDetail", { id: client.id })}
            style={({ pressed }) => [styles.who, pressed && styles.pressed]}
          >
            <Rosette facts={facts} typeName={typeName} size={52} />
            <View style={styles.name}>
              <Text variant="name">{client.name}</Text>
              <Text variant="quiet" color="dim">
                {typeName}, <Text variant="quiet" color={isLate ? "lateText" : "dim"}>{when}</Text>
              </Text>
              {isLate && grace ? <Text variant="small" color="dim">{grace}</Text> : null}
            </View>
          </Pressable>
          <View style={styles.side}>
            <Text variant="amount">{payment.amount_due ? formatRupees(owed) : "No amount"}</Text>
            <MarkPaidButton payment={payment} client={client.name} marking={marking} isQuiet={!isLate} />
          </View>
        </View>
      </View>
    );
  },
  (a, b) => a.row === b.row && a.today === b.today && a.isLate === b.isLate && a.marking.savingId === b.marking.savingId,
);

function More({ group }: { group: Group }) {
  const navigation = useAppNavigation<"TodayHome">();
  if (group.count <= group.data.length) return null;
  const view = group.key === "late" ? "overdue" : "unpaid";

  return (
    <View style={[styles.column, styles.more]}>
      <Text color="dim">{`The first ${group.data.length} of ${group.count.toLocaleString("en-IN")}.`}</Text>
      <Button
        title={view === "overdue" ? "All late payments" : "All unpaid payments"}
        onPress={() => navigation.navigate("PaymentList", { view })}
        isQuiet
      />
    </View>
  );
}

function Footer() {
  const navigation = useAppNavigation<"TodayHome">();
  const [signingOut, setSigningOut] = useState(false);
  const [problem, setProblem] = useState("");

  async function handleSignOut() {
    setSigningOut(true);
    setProblem("");
    try {
      await signOut();
    } catch (error) {
      setProblem(`You are still signed in. ${errorMessage(error)}`);
    } finally {
      setSigningOut(false);
    }
  }

  const notifications = useNotificationState();

  return (
    <View style={[styles.column, styles.footer]}>
      {notifications === "blocked" ? (
        <View style={styles.blocked}>
          <Text color="dim">This phone does not tell you about new messages and payments.</Text>
          <Button title="Allow notifications" onPress={() => Linking.openSettings()} isQuiet style={styles.stepAction} />
        </View>
      ) : null}
      {problem ? <Problem message={problem} /> : null}
      <View style={styles.actions}>
        <Button
          title="View policies"
          onPress={() => navigation.navigate("PolicyList")}
          isQuiet
        />
        <Button title="Sign out" onPress={handleSignOut} isBusy={signingOut} isQuiet />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  // Room at the end so that the notice never covers the last row.
  content: { paddingBottom: 88 },
  column: { ...COLUMN, paddingHorizontal: EDGE },
  above: { position: "absolute", left: 0, right: 0, top: -1000, height: 1000 },
  big: { fontFamily: FONTS.heavy, marginTop: 14 },
  quiet: { fontFamily: FONTS.quiet },
  sub: { marginTop: 8, marginBottom: 8, fontSize: 17, lineHeight: 25 },
  sum: { fontFamily: FONTS.bold, fontSize: 17, lineHeight: 25 },
  noRibbon: { height: 60 },
  problem: { paddingTop: 20 },
  renewals: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 14, borderBottomWidth: 1 },
  help: { paddingTop: 9 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 13, borderBottomWidth: 1 },
  who: { flex: 1, flexDirection: "row", alignItems: "center", gap: 13, minHeight: 64 },
  pressed: { opacity: 0.6 },
  name: { flex: 1 },
  side: { alignItems: "flex-end", gap: 6 },
  step: { paddingVertical: 15, gap: 4, borderBottomWidth: 1 },
  stepAction: { alignSelf: "flex-start", marginTop: 8 },
  nothing: { paddingTop: 34, gap: 8 },
  blocked: { gap: 4 },
  more: { paddingTop: 14, gap: 10, alignItems: "flex-start" },
  footer: { paddingTop: 40, gap: 16 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
});
