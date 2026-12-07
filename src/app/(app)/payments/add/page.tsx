import type { Metadata } from "next";
import { loadCandidateFor, requirePage } from "@/lib/auth/guard";
import { PageHeader } from "@/components/layout/page-header";
import { PaymentForm, type PaymentFormInitial } from "@/modules/payments/payment-form";
import { RiaBanner } from "@/modules/payments/ria-banner";

export const metadata: Metadata = { title: "Add payment" };

/** Add a payment: pick the candidate from a searchable dropdown, then fill in the ledger entry (and optional reminder). */
export default async function AddPaymentPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requirePage("payments.prepare");
  const sp = await searchParams;
  const initial: PaymentFormInitial = {};

  // optional deep link: /payments/add?candidateId=<id> pre-selects (but does not lock) the candidate
  if (sp.candidateId) {
    const c = await loadCandidateFor(user, sp.candidateId);
    if (c) {
      initial.candidateId = c._id;
      initial.candidateLabel = `${c.candidateCode} · ${c.legalName}`;
    }
  }

  return (
    <>
      <PageHeader title="Add payment" description="Choose a candidate, enter the payment and (optionally) set a reminder. It is saved as a Draft for approval; the transfer itself is made outside the CRM." />
      <RiaBanner />
      <PaymentForm mode="create" picker="combobox" initial={initial} />
    </>
  );
}
