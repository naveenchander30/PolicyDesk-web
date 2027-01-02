import { expect, type Page, test } from "@playwright/test";
import { DEMO } from "../demo/whatsapp";
import { CLIENT, WHATSAPP_URL } from "./fake-supabase";
import { signIn } from "./sign-in";

// One story, because every step needs the one before.
test.describe.configure({ mode: "serial", timeout: 60_000 });

let page: Page;
let phones: Page;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
  page = await context.newPage();
  phones = await context.newPage();
  await page.goto("/login");
  await signIn(page);
  await expect(page).toHaveURL("/today");
});

test.afterAll(() => page.context().close());

/** Writes to the agent from a client's phone. */
async function write(from: string, name: string, text: string, file = "") {
  await phones.goto(WHATSAPP_URL);
  await phones.getByLabel("Phone number").fill(from);
  await phones.getByLabel("Name").fill(name);
  await phones.getByLabel("Text").fill(text);
  await phones.getByLabel("Attach").selectOption(file);
  await phones.getByRole("button", { name: "Send" }).click();
  await expect(phones.getByRole("status")).toHaveText("Sent.");
}

async function expectNothingOverflows() {
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(wide, `${page.url()} at ${width} px`).toBeLessThanOrEqual(0);
  }
}

test("a number is connected in Settings, and the secrets are never shown again", async () => {
  await page.goto("/settings");
  await expect(page.getByText("stops working in the normal WhatsApp")).toBeVisible();
  await page.getByLabel("Phone number ID").fill(DEMO.numberId);
  await page.getByLabel("WhatsApp Business account ID").fill(DEMO.accountId);
  await page.getByLabel("Access token").fill("not-the-right-token-at-all");
  await page.getByLabel("App secret").fill(DEMO.appSecret);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("WhatsApp refused the access token")).toBeVisible();

  await page.getByLabel("Access token").fill(DEMO.accessToken);
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("This number is not registered with WhatsApp yet")).toBeVisible();
  await page.getByLabel("PIN").fill("123456");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("It works: Demo Insurance")).toBeVisible();

  await page.reload();
  await expect(page.getByLabel("Access token")).toHaveValue("");
  const automatic = page.getByRole("checkbox", { name: "Send WhatsApp reminders 10 days before payment" });
  await expect(automatic).not.toBeChecked();
  await automatic.click();
  await expect(automatic).toBeChecked();
  await page.reload();
  await expect(automatic).toBeChecked();
  await automatic.click();
  await expect(automatic).not.toBeChecked();
  await page.reload();
  await expect(automatic).not.toBeChecked();
  const html = await page.content();
  expect(html).not.toContain(DEMO.accessToken);
  expect(html).not.toContain(DEMO.appSecret);
  await expectNothingOverflows();
  await page.getByText("How to connect, step by step").click();
  await expectNothingOverflows();
});

test("the webhook address from Settings works at WhatsApp", async () => {
  const [address, token] = await page.locator(".detail-list code").allTextContents();
  await phones.goto(WHATSAPP_URL);
  await phones.getByLabel("Callback URL").fill(address);
  await phones.getByLabel("Verify token").fill(token);
  await phones.getByRole("button", { name: "Verify and save" }).click();
  await expect(phones.getByRole("status")).toHaveText("The address works.");
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText("It works: Demo Insurance")).toBeVisible();
  await expect(page.getByText("Enter the address below")).toHaveCount(0);
});

test("a message appears without a reload, and the answer is followed until it is read", async () => {
  await page.goto("/messages");
  await expect(page.getByText("No messages yet.")).toBeVisible();
  await write(CLIENT.phone, "Asha", "Did you get my payment?");
  await page.bringToFront();

  const row = page.getByRole("navigation", { name: "Conversations" }).getByRole("link", { name: CLIENT.name });
  await expect(row).toContainText("Did you get my payment?", { timeout: 15_000 });
  await expect(page.getByRole("link", { name: /Messages.*1 unread/ })).toBeVisible();
  await row.click();

  const chat = page.getByRole("region", { name: /^Messages with/ });
  await expect(chat).toContainText("Today");
  await expect(page.getByRole("complementary", { name: "Client" })).toContainText("₹1,50,000");
  await expect(page.getByText(/You can write freely for another 23 hours/)).toBeVisible();

  await page.getByLabel("Message", { exact: true }).fill("Yes, thank you.");
  await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(chat.getByText("Yes, thank you.")).toBeVisible();
  await expect(chat.getByText(/· Read/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("");
  await expectNothingOverflows();
});

test("received pictures are shown and documents can be downloaded", async () => {
  await write(CLIENT.phone, "Asha", "My car", "image");
  await write(CLIENT.phone, "Asha", "", "document");
  await page.bringToFront();
  const picture = page.getByRole("img", { name: /Picture from the client/ });
  await expect(picture).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Policy.pdf" }).click();
  expect((await download).suggestedFilename()).toBe("Policy.pdf");
});

test("someone unknown can be added as a client", async () => {
  await write("919811111111", "Ravi Kumar", "I need car insurance");
  await page.bringToFront();
  await page.goto("/messages?filter=needs-reply");
  await page.getByRole("link", { name: /Ravi Kumar/ }).click();
  await expect(page.getByText("No client has the number +919811111111.")).toBeVisible();
  await page.getByRole("link", { name: "Add as client" }).click();
  await expect(page.getByLabel("Name")).toHaveValue("Ravi Kumar");
  await page.getByRole("button", { name: /Create|Add|Save/ }).click();
  await expect(page).toHaveURL(/\/messages\//);
  await expect(page.getByRole("heading", { name: "Ravi Kumar" })).toBeVisible();
  await expect(page.getByText("Not recorded yet whether this client agreed")).toBeVisible();
});

test("conversations are found by name and number", async () => {
  await page.goto("/messages");
  const list = page.getByRole("navigation", { name: "Conversations" });
  for (const words of ["kumar", "98111 11111"]) {
    await list.getByRole("searchbox").fill(words);
    await list.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/q=/);
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list).toContainText("Ravi Kumar");
  }
  await page.goto("/messages?q=nobody");
  await expect(page.getByText("No conversation matches your search.")).toBeVisible();
});

test("without a message from the client only a template can be sent, after permission", async () => {
  await page.goto(`/clients/${CLIENT.id}`);
  await page.goto("/clients/new");
  await page.getByLabel("Name").fill("Meena Shah");
  await page.getByLabel("Phone").fill("98222 22222");
  await page.getByRole("button", { name: /Create|Add|Save/ }).click();
  await expect(page).toHaveURL(/\/clients(?!\/new)/);
  await page.goto("/clients");
  await page.getByRole("link", { name: "Meena Shah" }).first().click();
  await page.getByRole("button", { name: "Open chat" }).click();
  await expect(page).toHaveURL(/\/messages\//);
  await expect(page.getByLabel("Message", { exact: true })).toHaveCount(0);
  await expect(page.getByText("It is not recorded that this client agreed")).toBeVisible();

  await page.getByLabel("How did they agree").selectOption("phone_call");
  await page.getByRole("button", { name: "Record permission" }).click();
  await page.getByLabel("Template").selectOption({ label: "document request (en)" });
  await page.getByLabel("Text for {{2}}").fill("RC copy");
  await expect(page.getByText("Hello Meena Shah, please send me your RC copy for your policy.")).toBeVisible();
  await page.getByRole("button", { name: "Send template" }).click();
  await expect(page.getByRole("region", { name: /^Messages with/ })).toContainText("RC copy", { timeout: 15_000 });
  await expectNothingOverflows();
});

test("a reminder goes out from the page that Today links to, once the permission is recorded", async () => {
  await page.goto("/today");
  await page.getByRole("link", { name: "Review reminders" }).click();
  await expect(page).toHaveURL("/reminders");
  const card = page.getByRole("region", { name: "Payment reminders" });
  await expect(card.getByRole("button", { name: /^Send/ })).toHaveCount(0);
  await card.getByText("All of them have agreed").click();
  await card.getByLabel("How did they agree").selectOption("in_person");
  await expectNothingOverflows();
  await card.getByRole("button", { name: "Record permission for 1 client" }).click();
  await card.getByRole("button", { name: "Send 1 reminder" }).click();
  await expect(card.getByText("Sent 1 reminder.")).toBeVisible();
  await expect(card.getByText("Nobody needs a reminder right now.")).toBeVisible();
  await phones.goto(WHATSAPP_URL);
  await expect(phones.getByText(`Hello ${CLIENT.name}, this is a reminder about your payment.`)).toBeVisible();
  await page.bringToFront();
});

test("a message in the agent's own WhatsApp is asked about, also later", async () => {
  await page.goto(`/clients/${CLIENT.id}`);
  await page.context().route("https://wa.me/**", (route) => route.fulfill({ body: "WhatsApp" }));
  await page.getByRole("button", { name: `Message ${CLIENT.name} on WhatsApp` }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Hello & welcome");
  await expectNothingOverflows();
  const opened = page.context().waitForEvent("page");
  await dialog.getByRole("link", { name: "Open WhatsApp" }).click();
  const whatsApp = await opened;
  await expect(whatsApp).toHaveURL("https://wa.me/919876543210?text=Hello%20%26%20welcome");
  await whatsApp.close();
  await dialog.getByRole("button", { name: "Answer later" }).click();

  const question = page.getByRole("region", { name: "Questions about messages" });
  await expect(question).toContainText(CLIENT.name);
  await question.getByRole("button", { name: "Yes, I sent it" }).click();
  await expect(question).toHaveCount(0);
});

test("an unclear request to stop is asked about, and stops messages after a yes", async () => {
  await write("919811111111", "Ravi Kumar", "stop this now yaar");
  await page.bringToFront();
  await page.goto("/today");
  const question = page.getByRole("region", { name: "Questions about messages" });
  await expect(question).toContainText("Does Ravi Kumar want no more WhatsApp messages?");
  await expectNothingOverflows();
  await question.getByRole("button", { name: "Yes, stop messages" }).click();
  await expect(question).toHaveCount(0);
  await page.goto("/messages");
  await page.getByRole("link", { name: /Ravi Kumar/ }).click();
  await expect(page.getByText("Asked not to be messaged")).toBeVisible();
});

test("on a phone the list comes first, then the chat", async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/messages");
  const list = page.getByRole("navigation", { name: "Conversations" });
  await list.getByRole("link", { name: new RegExp(CLIENT.name) }).click();
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  await expect(list).toBeHidden();
  await page.getByRole("link", { name: "Back to Messages" }).click();
  await expect(list).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("a conversation can be deleted, and the number disconnected", async () => {
  await page.goto("/messages");
  await page.getByRole("link", { name: /Ravi Kumar/ }).click();
  await page.getByRole("button", { name: "Delete conversation" }).click();
  await page.getByRole("button", { name: "Delete for good" }).click();
  await expect(page).toHaveURL("/messages");
  await expect(page.getByRole("link", { name: /Ravi Kumar/ })).toHaveCount(0);

  await page.goto("/settings");
  await page.getByRole("heading", { name: "WhatsApp" }).click();
  await page.getByText("Change or disconnect").click();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.getByRole("button", { name: "Disconnect now" }).click();
  await expect(page.getByRole("heading", { name: "Connect a number" })).toBeVisible();
  await page.goto("/messages");
  await expect(page.getByText("No WhatsApp Business number is connected")).toBeVisible();
});
