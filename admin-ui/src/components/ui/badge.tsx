import * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = (props: {
  variant?: "default" | "secondary" | "destructive" | "outline";
}) => {
  const { variant = "default" } = props;
  return cn(
    "inline-flex items-center rounded-full border border-transparent px-2.5 py-0.5 text-xs font-semibold capitalize transition-colors",
    variant === "default"
      ? "bg-primary/10 text-primary"
      : variant === "secondary"
      ? "bg-secondary text-secondary-foreground"
      : variant === "destructive"
      ? "bg-destructive/10 text-destructive"
      : variant === "outline"
      ? "border-input bg-transparent text-muted-foreground"
      : ""
  );
};

const Badge = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & { variant?: "default" | "secondary" | "destructive" | "outline" }
>(({ className, variant, ...props }, ref) => (
  <div
    ref={ref}
    className={cn(badgeVariants({ variant }), className)}
    {...props}
  />
));
Badge.displayName = "Badge";

export { Badge, badgeVariants };
