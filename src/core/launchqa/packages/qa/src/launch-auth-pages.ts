/** Pages that intentionally omit search indexing or canonical tags (login, account, and similar). */
export function isAuthOrAccountPage(pageUrl: string, pageTitle = ""): boolean {
  let path = pageUrl.toLowerCase();
  try {
    path = new URL(pageUrl).pathname.toLowerCase();
  } catch {
    // keep raw
  }
  const pathHints = [
    "/sign-in",
    "/signin",
    "/log-in",
    "/login",
    "/sign-up",
    "/signup",
    "/register",
    "/create-account",
    "/account",
    "/password",
    "/reset-password",
    "/forgot-password",
    "/forgot",
  ];
  if (pathHints.some((hint) => path === hint || path.startsWith(`${hint}/`))) return true;
  const title = pageTitle.toLowerCase();
  const titleHints = [
    "sign in",
    "log in",
    "login",
    "sign up",
    "register",
    "create account",
    "account",
    "password",
    "reset password",
    "forgot password",
  ];
  return titleHints.some((hint) => title.includes(hint));
}