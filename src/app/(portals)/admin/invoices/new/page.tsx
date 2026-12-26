import { Suspense } from "react";
import { AdminInvoiceDetailClient } from "@/components/portals/admin-invoice-detail-client";

interface PageProps {
  searchParams?: Promise<{ poId?: string; invoiceType?: string }>;
}

async function AdminNewInvoiceContent({ searchParams }: PageProps) {
  const params = (await searchParams) ?? {};
  const poId = String(params.poId ?? "").trim();
  const invoiceType = params.invoiceType === "usd" ? "usd" : "aed";
  return (
    <div className="animate-fade-in">
      <AdminInvoiceDetailClient poId={poId} invoiceType={invoiceType} />
    </div>
  );
}

export default function AdminNewInvoicePage({ searchParams }: PageProps) {
  return (
    <Suspense fallback={<div className="h-64 flex items-center justify-center text-sm text-muted-foreground">Loading invoice builder...</div>}>
      <AdminNewInvoiceContent searchParams={searchParams} />
    </Suspense>
  );
}
