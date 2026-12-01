import { Card, CardContent } from "@/components/ui/card";
import { ArrowDown, ArrowUp } from "lucide-react";

export interface Stat {
  name: string;
  value: string | number;
  change: string;
  trend: "up" | "down" | "neutral";
}

interface StatsProps {
  stats: Stat[];
}

export function Stats({ stats }: StatsProps) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      {stats.map((stat, index) => (
        <Card
          key={index}
          className="overflow-hidden"
        >
          <CardContent className="p-5">
            <div className="flex flex-col gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {stat.name}
              </span>
              <span className="text-3xl font-bold tabular-nums tracking-tight">
                {stat.value}
              </span>
              <div className="flex items-center">
                <span
                  className={`flex items-center text-xs font-medium ${
                    stat.trend === "up"
                      ? "text-emerald-600 dark:text-emerald-400"
                      : stat.trend === "down"
                      ? "text-red-600 dark:text-red-400"
                      : "text-muted-foreground"
                  }`}
                >
                  {stat.trend === "up" ? (
                    <ArrowUp size={12} className="mr-1" />
                  ) : stat.trend === "down" ? (
                    <ArrowDown size={12} className="mr-1" />
                  ) : null}
                  {stat.change}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
