import { ReactNode, useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { NavLink, useNavigate } from "@/lib/router-shim";
import {
  LayoutDashboard,
  History,
  Tv,
  Settings,
  LogOut,
  User as UserIcon,
  GitBranch,
  Package,
  Layers,
  Target,
  Workflow,
  ShieldCheck,
  Truck,
  Warehouse,
  KeyRound,
  Activity,
  Puzzle,
  ShoppingCart,
  ClipboardCheck,
  MessageSquare,
  Menu,
  Plug,
  Boxes,
  ArrowDownCircle,
  Users,
  FileText,
} from "lucide-react";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "./ui/sheet";
import { Logo } from "./Logo";
import { Button } from "./ui/button";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { useAuth } from "@/hooks/useAuth";
import { useBranch } from "@/hooks/useBranch";
import { useProfile } from "@/hooks/useProfile";
import { useRole } from "@/hooks/useRole";

type NavSection =
  | "CONTROL CENTER"
  | "PRODUCTION"
  | "MATERIALS & PROCUREMENT"
  | "QUALITY"
  | "SALES & ACCOUNTS"
  | "MASTER DATA"
  | "MONITORING & AUDIT"
  | "SYSTEM ADMINISTRATION"
  | "ACCOUNT";

type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  roles: readonly string[];
  section: NavSection;
};

const SECTIONS: readonly NavSection[] = [
  "CONTROL CENTER",
  "PRODUCTION",
  "MATERIALS & PROCUREMENT",
  "QUALITY",
  "SALES & ACCOUNTS",
  "MASTER DATA",
  "MONITORING & AUDIT",
  "SYSTEM ADMINISTRATION",
  "ACCOUNT",
];

// Display order of items inside each section (business workflow order).
// Items not listed keep their relative order after the listed ones.
const SECTION_ITEM_ORDER: Record<NavSection, readonly string[]> = {
  "CONTROL CENTER": ["Dashboard"],
  PRODUCTION: ["Daily Overview", "Monthly Target", "Processes", "Manager Override"],
  "MATERIALS & PROCUREMENT": [
    "Purchase Requests",
    "Purchase Orders",
    "Goods Receipt",
    "Material Transfer",
    "Inventory",
    "Stocks",
    "Suppliers",
  ],
  QUALITY: ["Quality Status", "Quality Checks", "QC Approvals"],
  "SALES & ACCOUNTS": ["Incoming POs", "Sales"],
  "MASTER DATA": ["Products", "Bill of Materials", "Raw Materials", "Accessories", "Branches"],
  "MONITORING & AUDIT": ["TV Mode", "Activity Status", "History"],
  "SYSTEM ADMINISTRATION": ["User Management", "Zoho Books", "WhatsApp", "Settings"],
  ACCOUNT: ["Profile"],
};

const allLinks: NavItem[] = [
  {
    to: "/manager-dashboard",
    label: "Dashboard",
    icon: LayoutDashboard,
    end: true,
    roles: ["manager"],
    section: "CONTROL CENTER",
  },
  {
    to: "/user-dashboard",
    label: "Dashboard",
    icon: LayoutDashboard,
    end: true,
    roles: ["user"],
    section: "CONTROL CENTER",
  },
  {
    to: "/purchase-dashboard",
    label: "Dashboard",
    icon: LayoutDashboard,
    end: true,
    roles: ["purchase"],
    section: "CONTROL CENTER",
  },
  {
    to: "/quality-dashboard",
    label: "Dashboard",
    icon: LayoutDashboard,
    end: true,
    roles: ["quality"],
    section: "CONTROL CENTER",
  },
  {
    to: "/accounts-dashboard",
    label: "Dashboard",
    icon: LayoutDashboard,
    end: true,
    roles: ["accounts"],
    section: "CONTROL CENTER",
  },
  {
    to: "/daily-overview",
    label: "Daily Overview",
    icon: Layers,
    roles: ["manager", "user"],
    section: "PRODUCTION",
  },
  {
    to: "/monthly-target",
    label: "Monthly Target",
    icon: Target,
    roles: ["manager"],
    section: "PRODUCTION",
  },
  {
    to: "/processes",
    label: "Processes",
    icon: Workflow,
    roles: ["manager"],
    section: "PRODUCTION",
  },
  {
    to: "/inventory",
    label: "Inventory",
    icon: Warehouse,
    roles: ["manager", "user", "purchase", "quality"],
    section: "MATERIALS & PROCUREMENT",
  },
  {
    to: "/stock",
    label: "Stocks",
    icon: Package,
    roles: ["manager", "user", "purchase", "quality", "accounts"],
    section: "MATERIALS & PROCUREMENT",
  },
  {
    to: "/quality-status",
    label: "Quality Status",
    icon: ClipboardCheck,
    roles: ["manager", "user"],
    section: "QUALITY",
  },
  {
    to: "/quality-checks",
    label: "Quality Checks",
    icon: ClipboardCheck,
    roles: ["quality"],
    section: "QUALITY",
  },
  {
    to: "/qc-approvals",
    label: "QC Approvals",
    icon: ShieldCheck,
    roles: ["manager"],
    section: "QUALITY",
  },
  {
    to: "/incoming-production-orders",
    label: "Incoming POs",
    icon: FileText,
    roles: ["manager", "user", "accounts"],
    section: "SALES & ACCOUNTS",
  },
  {
    to: "/bigfox-sales-orders",
    label: "Sales Orders",
    icon: FileText,
    roles: ["manager", "accounts"],
    section: "SALES & ACCOUNTS",
  },
  {
    to: "/material-transfer",
    label: "Material Transfer",
    icon: Truck,
    roles: ["manager", "user", "purchase"],
    section: "MATERIALS & PROCUREMENT",
  },
  {
    to: "/purchase-requests",
    label: "Purchase Requests",
    icon: ShoppingCart,
    roles: ["manager", "purchase"],
    section: "MATERIALS & PROCUREMENT",
  },
  {
    to: "/purchase-orders",
    label: "Purchase Orders",
    icon: FileText,
    roles: ["manager", "purchase", "accounts"],
    section: "MATERIALS & PROCUREMENT",
  },
  {
    to: "/suppliers",
    label: "Suppliers",
    icon: Users,
    roles: ["purchase"],
    section: "MATERIALS & PROCUREMENT",
  },
  {
    to: "/goods-receipt",
    label: "Goods Receipt",
    icon: ArrowDownCircle,
    roles: ["manager"],
    section: "MATERIALS & PROCUREMENT",
  },
  {
    to: "/manager-override",
    label: "Manager Override",
    icon: KeyRound,
    roles: ["manager"],
    section: "PRODUCTION",
  },
  {
    to: "/history",
    label: "History",
    icon: History,
    roles: ["manager"],
    section: "MONITORING & AUDIT",
  },
  {
    to: "/branches",
    label: "Branches",
    icon: GitBranch,
    roles: ["manager"],
    section: "MASTER DATA",
  },
  {
    to: "/products",
    label: "Products",
    icon: Package,
    roles: ["manager"],
    section: "MASTER DATA",
  },
  {
    to: "/bom",
    label: "Bill of Materials",
    icon: Boxes,
    roles: ["manager"],
    section: "MASTER DATA",
  },
  {
    to: "/raw-materials",
    label: "Raw Materials",
    icon: Package,
    roles: ["manager"],
    section: "MASTER DATA",
  },
  {
    to: "/accessories",
    label: "Accessories",
    icon: Puzzle,
    roles: ["manager"],
    section: "MASTER DATA",
  },
  {
    to: "/tv",
    label: "TV Mode",
    icon: Tv,
    roles: ["manager", "user"],
    section: "MONITORING & AUDIT",
  },
  {
    to: "/activity-status",
    label: "Activity Status",
    icon: Activity,
    roles: ["manager", "user"],
    section: "MONITORING & AUDIT",
  },
  {
    to: "/zoho-integration",
    label: "Zoho Books",
    icon: Plug,
    roles: ["manager", "accounts"],
    section: "SYSTEM ADMINISTRATION",
  },
  {
    to: "/settings",
    label: "Settings",
    icon: Settings,
    roles: ["manager"],
    section: "SYSTEM ADMINISTRATION",
  },
  {
    to: "/whatsapp-config",
    label: "WhatsApp",
    icon: MessageSquare,
    roles: ["manager"],
    section: "SYSTEM ADMINISTRATION",
  },
  {
    to: "/user-management",
    label: "User Management",
    icon: Users,
    roles: ["manager"],
    section: "SYSTEM ADMINISTRATION",
  },
  {
    to: "/profile",
    label: "Profile",
    icon: UserIcon,
    roles: ["manager", "user", "purchase", "quality", "accounts"],
    section: "ACCOUNT",
  },
];

export const AppShell = ({ children }: { children: ReactNode }) => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { data: profile } = useProfile();
  const { role } = useRole();
  const userRole = role?.role ?? null;
  const { authoritativeBranchId, authoritativeLoading } = useBranch();
  const showNoBranch = !!user && !authoritativeLoading && !authoritativeBranchId;
  const [sidebarOpen, setSidebarOpen] = useState(false);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1152px)");
    const closeOnDesktop = () => {
      if (desktop.matches) setSidebarOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  const logout = async () => {
    const userEmail = user?.email;
    const userId = user?.id;
    (supabase as any)
      .from("activity_logs")
      .insert({
        action: "user_logout",
        description: `User logged out: ${userEmail ?? "Unknown"}`,
        user_id: userId ?? null,
        user_name: userEmail?.split("@")[0] ?? "Unknown",
        user_role: userRole,
      })
      .then(() => {})
      .catch(() => {});
    await supabase.auth.signOut();
    toast.success("Signed out");
    navigate("/login");
  };

  const displayName = profile?.display_name || user?.email?.split("@")[0] || "User";
  const initials = displayName.slice(0, 2).toUpperCase();

  const links = allLinks.filter((l) => l.roles.includes(userRole ?? ""));

  // Visual grouping only — same role filtering, routes, and visibility as
  // before. Items inside each section follow the business-workflow order.
  const groupedLinks = SECTIONS.map((section) => {
    const order = SECTION_ITEM_ORDER[section];
    const rank = (label: string) => {
      const i = order.indexOf(label);
      return i === -1 ? order.length : i;
    };
    const items = links
      .filter((l) => l.section === section)
      .sort((a, b) => rank(a.label) - rank(b.label));
    return { section, items };
  }).filter((g) => g.items.length > 0);

  const navigation = (
    <>
      <Logo />
      {userRole && (
        <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-primary/10 text-primary w-fit">
          <ShieldCheck className="h-3 w-3" />
          {userRole}
        </span>
      )}
      <nav aria-label="Main navigation" className="flex flex-col gap-1 mt-2">
        {groupedLinks.map(({ section, items }, gi) => (
          <div key={section} className="flex flex-col gap-1">
            {groupedLinks.length > 1 && (
              <span
                className={`px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/60 ${
                  gi === 0 ? "pt-1" : "pt-3"
                }`}
              >
                {section}
              </span>
            )}
            {items.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                onClick={() => setSidebarOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-3 min-[1152px]:py-2.5 rounded-lg text-sm font-medium transition-smooth ${
                    isActive
                      ? "bg-primary/15 text-primary shadow-glow-primary"
                      : "text-muted-foreground hover:text-foreground hover:bg-secondary/60"
                  }`
                }
              >
                {to === "/profile" && profile?.avatar_url ? (
                  <img
                    src={profile.avatar_url}
                    alt={displayName}
                    className="h-5 w-5 shrink-0 rounded-full object-cover ring-1 ring-primary/40"
                  />
                ) : to === "/profile" ? (
                  <span className="h-5 w-5 shrink-0 rounded-full bg-primary/15 grid place-items-center text-[10px] font-semibold text-primary">
                    {initials}
                  </span>
                ) : (
                  <Icon className="h-4 w-4 shrink-0" />
                )}
                <span>{label}</span>
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
      <div className="mt-auto pb-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={logout}
          className="w-full justify-start gap-2 text-destructive hover:text-destructive"
        >
          <LogOut className="h-4 w-4" />
          <span>Sign out</span>
        </Button>
      </div>
    </>
  );
  const bottomNavLinks = links.slice(0, 5);

  return (
    <div className="min-h-dvh flex flex-col min-[1152px]:flex-row">
      <header className="min-[1152px]:hidden sticky top-0 z-40 glass border-b px-3 sm:px-5 py-2 flex items-center justify-between gap-2">
        <Logo size="sm" />
        <div className="flex items-center gap-2">
          {userRole && (
            <span className="hidden min-[360px]:inline-flex text-[10px] font-semibold uppercase tracking-wider px-2 py-1 rounded-full bg-primary/10 text-primary">
              {userRole}
            </span>
          )}
          <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Open navigation" className="size-11">
                <Menu className="size-5" />
              </Button>
            </SheetTrigger>
            <SheetContent
              side="left"
              aria-describedby={undefined}
              className="flex flex-col w-[min(21rem,92vw)] gap-4 overflow-y-auto overscroll-contain p-4"
            >
              <SheetTitle className="sr-only">Navigation</SheetTitle>
              {navigation}
            </SheetContent>
          </Sheet>
        </div>
      </header>
      <aside className="hidden min-[1152px]:flex w-60 xl:w-64 2xl:w-72 h-dvh overflow-y-auto overscroll-contain glass border-r p-4 2xl:p-6 flex-col gap-4 sticky top-0 z-30 shrink-0">
        {navigation}
      </aside>

      {/* Main content */}
      <main className="app-workspace flex-1 min-w-0 px-3 py-4 sm:p-5 lg:p-6 grid-bg">
        <div className="max-w-7xl mx-auto animate-fade-in">
          {showNoBranch && (
            <div className="mb-4 rounded-lg border border-warning/40 bg-warning/5 px-4 py-3 text-sm text-warning">
              <p className="font-medium">No active branch selected</p>
              <p className="mt-1 text-xs">
                {userRole === "manager"
                  ? "Select a branch on the Main Dashboard. Branch pages will not show data from all branches."
                  : "Ask an administrator to assign your account to a branch. Branch pages will not show data from all branches."}
              </p>
            </div>
          )}
          {children}
        </div>
      </main>

      {/* Mobile bottom nav */}
      <nav className="min-[1152px]:hidden fixed bottom-0 left-0 right-0 z-40 glass border-t px-2 py-1 flex items-stretch safe-bottom">
        {bottomNavLinks.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `min-w-0 flex-1 flex flex-col items-center justify-center gap-0.5 px-0.5 py-1.5 rounded-lg text-[10px] font-medium transition-smooth ${
                isActive ? "text-primary" : "text-muted-foreground"
              }`
            }
          >
            <Icon className="h-5 w-5" />
            <span className="line-clamp-2 leading-3 text-center break-words w-full">{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
};
