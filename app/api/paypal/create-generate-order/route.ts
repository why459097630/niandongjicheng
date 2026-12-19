// Historical payment callbacks remain available for orders already created.
export async function POST() {
  return Response.json({ ok: false, error: "This checkout is no longer available." }, { status: 410 });
}
