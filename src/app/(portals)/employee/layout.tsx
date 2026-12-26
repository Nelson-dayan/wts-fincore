import { Suspense } from "react";
import { PortalBrand } from "@/components/layout/portal-brand";
import { getPrimaryCompanyLogoForPortal } from "@/lib/company/get-primary-company-logo";
import { PortalMobileDrawer } from "@/components/layout/portal-mobile-drawer";
import { PortalNavLink } from "@/components/layout/portal-nav-link";
import { PortalShell } from "@/components/layout/portal-shell";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { EmployeePortalProviders } from "@/components/portals/employee-portal-providers";
import { PortalUserBadge } from "@/components/layout/portal-user-badge";
import { PortalUserMenu } from "@/components/layout/portal-user-menu";
import {
  LayoutDashboard,
  FolderKanban,
  FileText,
  ShoppingBag,
  Receipt,
  CreditCard,
  DollarSign,
  Bell,
  UserCircle,
} from "lucide-react";
import { connection } from "next/server";
import { requireSession } from "@/lib/auth/require-role";
import { redirect } from "next/navigation";

async function EmployeePortalBrand() {
  const brandLogoSrc = await getPrimaryCompanyLogoForPortal();
  return <PortalBrand variant="employee" brandLogoSrc={brandLogoSrc} />;
}

async function EmployeePortalLayoutContent({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();
  try {
    const session = await requireSession();
    if (session.user.role === "admin" || session.user.role === "super_admin") {
      redirect("/admin");
    }
  } catch (err: any) {
    if (err && typeof err === "object" && "digest" in err && String(err.digest).startsWith("NEXT_REDIRECT")) {
      throw err;
    }
    redirect("/login");
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background md:flex-row font-sans text-foreground antialiased">
      {/* Mobile Navigation Drawer */}
      <PortalMobileDrawer
        brand={
          <Suspense fallback={<PortalBrand variant="employee" brandLogoSrc={null} />}>
            <EmployeePortalBrand />
          </Suspense>
        }
        actions={
          <>
            <ThemeToggle />
            <PortalUserMenu portal="employee" />
          </>
        }
      >
        <nav className="space-y-6" aria-label="Employee Mobile">
          <div className="space-y-1.5">
            <p className="px-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground/80">
              Core Workspace
            </p>
            <div className="grid gap-1">
              <PortalNavLink href="/employee" match="exact" className="w-full justify-start gap-2.5">
                <LayoutDashboard className="size-4 shrink-0" />
                <span>Overview</span>
              </PortalNavLink>
              <PortalNavLink href="/employee/projects" match="prefix" className="w-full justify-start gap-2.5">
                <FolderKanban className="size-4 shrink-0" />
                <span>Projects</span>
              </PortalNavLink>
              <PortalNavLink href="/employee/notifications" match="prefix" className="w-full justify-start gap-2.5">
                <Bell className="size-4 shrink-0" />
                <span>Notifications</span>
              </PortalNavLink>
              <PortalNavLink href="/employee/profile" match="prefix" className="w-full justify-start gap-2.5">
                <UserCircle className="size-4 shrink-0 text-primary" />
                <span>My Profile</span>
              </PortalNavLink>
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="px-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground/80">
              Financial Operations
            </p>
            <div className="grid gap-1">
              <PortalNavLink href="/employee/quotations" match="prefix" className="w-full justify-start gap-2.5">
                <FileText className="size-4 shrink-0" />
                <span>Quotations</span>
              </PortalNavLink>
              <PortalNavLink href="/employee/purchase-orders" match="prefix" className="w-full justify-start gap-2.5">
                <ShoppingBag className="size-4 shrink-0" />
                <span>POs</span>
              </PortalNavLink>
              <PortalNavLink href="/employee/invoices" match="prefix" className="w-full justify-start gap-2.5">
                <Receipt className="size-4 shrink-0" />
                <span>Invoices</span>
              </PortalNavLink>
              <PortalNavLink href="/employee/payments" match="prefix" className="w-full justify-start gap-2.5">
                <CreditCard className="size-4 shrink-0" />
                <span>Payments</span>
              </PortalNavLink>
              <PortalNavLink href="/employee/expenses" match="prefix" className="w-full justify-start gap-2.5">
                <DollarSign className="size-4 shrink-0" />
                <span>Expenses</span>
              </PortalNavLink>
            </div>
          </div>
        </nav>

        <div className="pt-4">
          <PortalUserBadge portal="employee" />
        </div>
      </PortalMobileDrawer>

      {/* Desktop Sidebar Navigation */}
      <aside className="hidden border-r border-border/80 bg-card text-card-foreground md:sticky md:top-0 md:block md:h-dvh md:w-64 md:shrink-0 overflow-hidden">
        <div className="flex h-full flex-col p-4">
          <div className="shrink-0 px-2 py-1 pb-4">
            <Suspense fallback={<PortalBrand variant="employee" brandLogoSrc={null} />}>
              <EmployeePortalBrand />
            </Suspense>
          </div>

          <nav
            className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain pr-1 space-y-5"
            aria-label="Employee Desktop"
          >
            <div className="space-y-1">
              <p className="px-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground/70">
                Core Workspace
              </p>
              <div className="space-y-0.5">
                <PortalNavLink href="/employee" match="exact" className="w-full justify-start gap-2.5">
                  <LayoutDashboard className="size-4 shrink-0" />
                  <span>Overview</span>
                </PortalNavLink>
                <PortalNavLink href="/employee/projects" match="prefix" className="w-full justify-start gap-2.5">
                  <FolderKanban className="size-4 shrink-0" />
                  <span>Projects</span>
                </PortalNavLink>
                <PortalNavLink href="/employee/notifications" match="prefix" className="w-full justify-start gap-2.5">
                  <Bell className="size-4 shrink-0" />
                  <span>Notifications</span>
                </PortalNavLink>
                <PortalNavLink href="/employee/profile" match="prefix" className="w-full justify-start gap-2.5">
                  <UserCircle className="size-4 shrink-0 text-primary" />
                  <span>My Profile</span>
                </PortalNavLink>
              </div>
            </div>

            <div className="space-y-1">
              <p className="px-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground/70">
                Finance Operations
              </p>
              <div className="space-y-0.5">
                <PortalNavLink href="/employee/quotations" match="prefix" className="w-full justify-start gap-2.5">
                  <FileText className="size-4 shrink-0" />
                  <span>Quotations</span>
                </PortalNavLink>
                <PortalNavLink href="/employee/purchase-orders" match="prefix" className="w-full justify-start gap-2.5">
                  <ShoppingBag className="size-4 shrink-0" />
                  <span>POs</span>
                </PortalNavLink>
                <PortalNavLink href="/employee/invoices" match="prefix" className="w-full justify-start gap-2.5">
                  <Receipt className="size-4 shrink-0" />
                  <span>Invoices</span>
                </PortalNavLink>
                <PortalNavLink href="/employee/payments" match="prefix" className="w-full justify-start gap-2.5">
                  <CreditCard className="size-4 shrink-0" />
                  <span>Payments</span>
                </PortalNavLink>
                <PortalNavLink href="/employee/expenses" match="prefix" className="w-full justify-start gap-2.5">
                  <DollarSign className="size-4 shrink-0" />
                  <span>Expenses</span>
                </PortalNavLink>
              </div>
            </div>
          </nav>

          <div className="shrink-0 pt-3 space-y-2">
            <PortalUserBadge portal="employee" />
            <div className="px-2 py-1 flex items-center justify-between text-[11px] text-muted-foreground font-mono">
              <span>Sec-DocuTrade v2.5</span>
              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">• Live</span>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area Shell */}
      <PortalShell>
        <header className="sticky top-0 z-30 hidden border-b border-border/80 bg-card/90 backdrop-blur-md md:block">
          <div className="mx-auto flex w-full max-w-7xl items-center justify-end gap-2.5 px-6 py-3">
            <ThemeToggle />
            <PortalUserMenu portal="employee" />
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-8 sm:py-8">
          <Suspense fallback={<div className="h-64 flex items-center justify-center text-sm text-muted-foreground">Loading workspace...</div>}>
            <EmployeePortalProviders>{children}</EmployeePortalProviders>
          </Suspense>
        </main>
      </PortalShell>
    </div>
  );
}

export default function EmployeePortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-background" />}>
      <EmployeePortalLayoutContent>{children}</EmployeePortalLayoutContent>
    </Suspense>
  );
}
