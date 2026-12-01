import { useState } from "react";
import { Link } from "@/lib/router-compat";
import { Button } from "@/components/ui/button";
import BrandLogo from "@/components/BrandLogo";
import { useAuth } from "@/api/auth-context";
import { ROUTES } from "@/lib/constants";
import { Menu, X } from "lucide-react";

const MOBILE_LINKS = [
  { label: "Overview", to: ROUTES.DASHBOARD },
  { label: "Courses", to: ROUTES.COURSES },
  { label: "Learners", to: ROUTES.LEARNERS },
];

const ROLE_LABELS: Record<string, string> = {
  platform_admin: "Platform admin",
  org_admin: "Organisation admin",
  instructor: "Instructor",
};

export default function Header({ onSignOut }: { onSignOut: () => void }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { session } = useAuth();

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/90 backdrop-blur-md">
      <div className="flex h-16 items-center justify-between gap-4 px-4 md:px-8">
        <Link
          to={ROUTES.DASHBOARD}
          className="flex items-center transition-opacity hover:opacity-80 md:hidden"
        >
          <BrandLogo className="text-lg" />
        </Link>

        <div className="ml-auto flex items-center gap-4">
          {session && (
            <div className="hidden text-right leading-tight sm:block">
              <div className="text-sm font-semibold">{session.name}</div>
              <div className="text-xs text-muted-foreground">
                {ROLE_LABELS[session.role] ?? session.role}
                {session.orgSlug ? ` · ${session.orgSlug}` : ""}
              </div>
            </div>
          )}
          <Button variant="outline" size="sm" onClick={onSignOut} className="hidden md:inline-flex">
            Sign out
          </Button>
          <button
            className="rounded-md p-1.5 text-foreground transition-colors hover:bg-muted md:hidden"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            aria-label="Toggle menu"
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </div>

      {mobileMenuOpen && (
        <nav className="border-t bg-background px-4 py-3 md:hidden" aria-label="Mobile">
          <div className="flex flex-col gap-1">
            {MOBILE_LINKS.map((link) => (
              <Link
                key={link.to}
                to={link.to}
                className="rounded-md px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
                onClick={() => setMobileMenuOpen(false)}
              >
                {link.label}
              </Link>
            ))}
            <Button
              variant="outline"
              onClick={() => { setMobileMenuOpen(false); onSignOut(); }}
              className="mt-2 w-full"
            >
              Sign out
            </Button>
          </div>
        </nav>
      )}
    </header>
  );
}
