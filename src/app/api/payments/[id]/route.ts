import { NextResponse } from "next/server";
import { paymentRoute } from "@/lib/payments/route";
import { getPaymentDetail } from "@/lib/payments/queries";

export const dynamic = "force-dynamic";

/** GET /api/payments/:id — detail with events, approvals, receipts metadata and linked payments. */
export const GET = paymentRoute(async (user, _req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const detail = await getPaymentDetail(user, id);
  return NextResponse.json(detail);
});
