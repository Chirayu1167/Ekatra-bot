import { useState, useEffect } from "react";
import { useLocation } from "@/lib/router-compat";
import { Link } from "@/lib/router-compat";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/api/auth-context";
import BrandLogo from "@/components/BrandLogo";
import { ROUTES, DASHBOARD_SECTIONS } from "@/lib/constants";
import {
  LayoutDashboard,
  BookOpen,
  Users,
  MessageCircle,
  AlertTriangle,
  Award,
  Clock,
  User,
  Settings,
  ChevronLeft,
  LogOut,
} from "lucide-react";

const getIcon = (icon: string) => {
  switch (icon) {
    case "LayoutDashboard": return <LayoutDashboard size={18} />;
    case "BookOpen": return <BookOpen size={18} />;
    case "Users": return <Users size={18} />;
    case "MessageCircle": return <MessageCircle size={18} />;
    case "AlertTriangle": return <AlertTriangle size={18} />;
    case "Award": return <Award size={18} />;
    case "Clock": return <Clock size={18} />;
    case "User": return <User size={18} />;
    case "Settings": return <Settings size={18} />;
    default: return <LayoutDashboard size={18} />;
  }
};

export default function Sidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const location = useLocation();
  const { signOut, session } = useAuth();
  const sections = session?.role === "instructor"
    ? DASHBOARD_SECTIONS.filter((section) => section.path !== ROUTES.BROADCASTS)
    : DASHBOARD_SECTIONS;

  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth < 768);
      if (window.innerWidth < 768) setCollapsed(true);
    };
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  return (
    <div
      className={cn(
        "sticky top-0 z-40 flex h-screen shrink-0 flex-col border-r border-border bg-card transition-all duration-300 ease-in-out",
        collapsed ? "w-[70px]" : "w-[240px]"
      )}
    >
      <div className="flex items-center h-16 px-4 border-b border-border">
        <Link to={ROUTES.DASHBOARD} className="flex items-center">
          <BrandLogo compact={collapsed} imageClassName="h-8 w-8" className="text-lg" />
        </Link>
        {!isMobile && (
          <button
            onClick={() => setCollapsed(!collapsed)}
            className="ml-auto text-muted-foreground hover:text-foreground transition-colors"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            <ChevronLeft
              size={18}
              className={cn(
                "transition-transform duration-300",
                collapsed && "rotate-180"
              )}
            />
          </button>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-4">
        <ul className="space-y-0.5">
          {sections.map((section) => (
            <li key={section.name}>
              <Link
                to={section.path}
                className={cn(
                  "group relative flex items-center rounded-md px-2 py-1.5 transition-colors",
                  "hover:bg-muted hover:text-foreground",
                  location.pathname === section.path
                    ? "bg-primary/10 font-semibold text-primary before:absolute before:-left-2 before:top-1.5 before:h-6 before:w-[3px] before:rounded-r before:bg-primary"
                    : "text-muted-foreground"
                )}
              >
                <span className="inline-flex items-center justify-center w-8 h-8">
                  {getIcon(section.icon)}
                </span>
                {!collapsed && (
                  <span className="ml-2 text-sm">{section.name}</span>
                )}
                {collapsed && (
                  <span className="fixed left-[70px] ml-2 px-2 py-1 rounded-md border bg-popover text-popover-foreground text-xs opacity-0 shadow-md group-hover:opacity-100 transition-opacity z-50 pointer-events-none">
                    {section.name}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div className="border-t border-border p-3">
        {!collapsed && session && (
          <div className="mb-2 px-2 leading-tight">
            <div className="truncate text-sm font-semibold">{session.name}</div>
            <div className="truncate text-xs capitalize text-muted-foreground">{session.role.replaceAll("_", " ")}</div>
          </div>
        )}
        <Button
          type="button"
          variant="ghost"
          onClick={() => void signOut()}
          className="w-full justify-start px-1 text-muted-foreground hover:text-foreground"
        >
          <span className="inline-flex h-8 w-8 items-center justify-center">
            <LogOut size={18} />
          </span>
          {!collapsed && <span className="ml-2 text-sm">Log out</span>}
        </Button>
      </div>
    </div>
  );
}
