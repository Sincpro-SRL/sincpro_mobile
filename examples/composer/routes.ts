import type { MobileRouter } from "@sincpro/mobile/composer";

// In the host, app/(private)/visit/[visit].tsx looks up composer.find(visit).
type VisitRoute = { pathname: "/(private)/visit/[visit]"; params: { visit: string } };

export function routeAdapter(host: {
  push(route: VisitRoute): void;
  close(key: string): void;
}): MobileRouter {
  return {
    present(visit) {
      host.push({ pathname: "/(private)/visit/[visit]", params: { visit: visit.key } });
    },
    dismiss(visit) {
      host.close(visit.key);
    },
  };
}
