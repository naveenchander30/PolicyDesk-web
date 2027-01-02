import { NextResponse } from "next/server";
import { asAgent, refuse } from "@/lib/auth/agent";
import { readJson } from "@/lib/request-body";
import { connect, CONNECTION_CHANGED } from "@/lib/whatsapp/connect";
import { serverKeyHash } from "@/lib/whatsapp/secrets";
import { fetchConnection } from "@/lib/whatsapp/connection";

export function POST(request: Request) {
  return asAgent(request, async ({ supabase }) => {
    const form = await readJson(request);
    const result = await connect(supabase, form ?? {});
    return "refused" in result ? refuse(422, result.refused) : NextResponse.json(result);
  });
}

/** Forgets the token and the app secret. Conversations stay. */
export function DELETE(request: Request) {
  return asAgent(request, async ({ supabase }) => {
    const body = await readJson(request);
    if (typeof body?.seen !== "string") return refuse(400, "It is not clear which connection to remove.");
    const { error } = await supabase.from("channel_connections").delete().eq("channel", "whatsapp").eq("external_id", body.seen);
    if (error) throw error;
    if (await fetchConnection(supabase)) return refuse(409, CONNECTION_CHANGED);
    return new Response(null, { status: 204 });
  });
}

/** Enrol only the signed-in agent and the business number shown on the page. */
export function PATCH(request: Request) {
  return asAgent(request, async ({ supabase }) => {
    const body = await readJson(request);
    if (typeof body?.seen !== "string" || typeof body.automatic !== "boolean") return refuse(400, "Choose a connected number.");
    const { data, error } = await supabase.from("channel_connections").update({
      reminder_key_hash: body.automatic ? serverKeyHash("reminders") : null,
      reminder_number: body.automatic ? body.seen : null
    }).eq("channel", "whatsapp").eq("external_id", body.seen).select("id").maybeSingle();
    if (error) throw error;
    if (!data) return refuse(409, CONNECTION_CHANGED);
    return new Response(null, { status: 204 });
  });
}
