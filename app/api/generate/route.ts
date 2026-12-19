// The legacy workflow generator is retired. Use the authenticated start-build route.
export async function POST() {
  return Response.json({ ok: false, error: "Use the authenticated hub generator." }, { status: 410 });
}
