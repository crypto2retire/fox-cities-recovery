type BrandEnvironment = {
  SITE_NAME?: string;
  SITE_ORIGIN?: string;
  SITE_SUPPORT_EMAIL?: string;
};
export function resolveSiteBrand(env: BrandEnvironment) {
  let origin: string | null = null;
  if (env.SITE_ORIGIN) {
    const url = new URL(env.SITE_ORIGIN);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw Error("Invalid site origin");
    origin = url.origin;
  }
  const name = env.SITE_NAME?.trim() || "Local Services";
  const supportEmail = env.SITE_SUPPORT_EMAIL?.trim() || null;
  if (supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail))
    throw Error("Invalid support email");
  return {
    name,
    origin,
    supportEmail,
    developmentLabel: !env.SITE_NAME?.trim(),
  };
}
export const siteBrand = resolveSiteBrand({
  SITE_NAME: process.env.SITE_NAME,
  SITE_ORIGIN: process.env.SITE_ORIGIN,
  SITE_SUPPORT_EMAIL: process.env.SITE_SUPPORT_EMAIL,
});
