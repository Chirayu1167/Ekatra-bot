export const APP_NAME = "Ekatra";
export const APP_DESCRIPTION = "Learning Platform";

export const ROUTES = {
  HOME: "/",
  LOGIN: "/",
  DASHBOARD: "/dashboard",
  COURSES: "/courses",
  LEARNERS: "/learners",
  COHORTS: "/cohorts",
  CHAT_HISTORY: "/chat-history",
  FLOWS: "/flows",
  PAYMENTS: "/payments",
  TEMPLATES: "/templates",
  ANALYTICS: "/analytics",
  BROADCASTS: "/broadcasts",
  DELIVERY: "/delivery",
  FAILURES: "/failures",
  CERTIFICATES: "/certificates",
  USERS: "/users",
  SCHEDULES: "/schedules",
  SETTINGS: "/settings",
};

/**
 * Sidebar order and icons mirror MicroLearn's console so both products feel the same; the
 * Ekatra-only pages (broadcasts, schedules, payments, certificates, delivery, failures) sit
 * in the gaps.
 */
export const DASHBOARD_SECTIONS = [
  { name: "Overview", path: ROUTES.DASHBOARD, icon: "LayoutDashboard" },
  { name: "Users", path: ROUTES.USERS, icon: "Users" },
  { name: "Learners", path: ROUTES.LEARNERS, icon: "Contact" },
  { name: "Cohorts", path: ROUTES.COHORTS, icon: "UsersRound" },
  { name: "Courses", path: ROUTES.COURSES, icon: "BookOpen" },
  { name: "Analytics", path: ROUTES.ANALYTICS, icon: "BarChart" },
  { name: "Broadcasts", path: ROUTES.BROADCASTS, icon: "Megaphone" },
  { name: "Schedules", path: ROUTES.SCHEDULES, icon: "Clock" },
  { name: "Chat History", path: ROUTES.CHAT_HISTORY, icon: "MessageCircle" },
  { name: "Flows", path: ROUTES.FLOWS, icon: "Workflow" },
  { name: "Templates", path: ROUTES.TEMPLATES, icon: "Webhook" },
  { name: "Payments", path: ROUTES.PAYMENTS, icon: "CreditCard" },
  { name: "Certificates", path: ROUTES.CERTIFICATES, icon: "Award" },
  { name: "Delivery", path: ROUTES.DELIVERY, icon: "Send" },
  { name: "Failures", path: ROUTES.FAILURES, icon: "AlertTriangle" },
  { name: "Settings", path: ROUTES.SETTINGS, icon: "Settings" },
];

/** Pages that need an organisation admin; instructors do not see them. */
export const ADMIN_ONLY_PATHS = new Set<string>([
  ROUTES.BROADCASTS,
  ROUTES.CHAT_HISTORY,
  ROUTES.FLOWS,
  ROUTES.TEMPLATES,
  ROUTES.PAYMENTS,
]);
