import { Suspense } from "react";
import { AdminQuotationsClient } from "@/components/portals/admin-quotations-client";

interface PageProps {
  searchParams?: Promise<{ projectId?: string }>;
}

async function EmployeeQuotationsContent({ searchParams }: PageProps) {
  const params = (await searchParams) ?? {};
  const projectId = params.projectId ? String(params.projectId) : "";
  return <AdminQuotationsClient initialProjectId={projectId} />;
}

export default function EmployeeQuotationsPage({ searchParams }: PageProps) {
  return (
    <Suspense fallback={<div className="h-64 flex items-center justify-center text-sm text-muted-foreground">Loading quotations...</div>}>
      <EmployeeQuotationsContent searchParams={searchParams} />
    </Suspense>
  );
}
