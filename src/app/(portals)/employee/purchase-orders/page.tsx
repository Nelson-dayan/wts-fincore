import { Suspense } from "react";
import { DashboardPageHeader } from "@/components/dashboard/page-header";
import { AdminPurchaseOrdersPageClient } from "@/components/portals/admin-purchase-orders-page-client";

interface PageProps {
  searchParams?: Promise<{ projectId?: string }>;
}

async function EmployeePurchaseOrdersContent({ searchParams }: PageProps) {
  const params = (await searchParams) ?? {};
  const projectId = params.projectId ? String(params.projectId) : "";
  const endpoint = projectId
    ? `/api/admin/purchase-orders?projectId=${encodeURIComponent(projectId)}`
    : "/api/admin/purchase-orders";

  return (
    <>
      <DashboardPageHeader title="POs" description="POs for your assigned projects." />
      <AdminPurchaseOrdersPageClient projectId={projectId} endpoint={endpoint} />
    </>
  );
}

export default function EmployeePurchaseOrdersPage({ searchParams }: PageProps) {
  return (
    <Suspense fallback={<div className="h-64 flex items-center justify-center text-sm text-muted-foreground">Loading purchase orders...</div>}>
      <EmployeePurchaseOrdersContent searchParams={searchParams} />
    </Suspense>
  );
}
