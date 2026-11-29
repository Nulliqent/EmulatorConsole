import { AnnounceProvider } from "./announce";
import { Shell } from "./Shell";
import { RouterProvider, matchPath, useRouter } from "./router";
import { ServiceFrame } from "./pages/Service";
import { Services } from "./pages/Services";
import { StatusProvider } from "./status";
import { CallsPage } from "./pages/Calls";
import { Page, Placeholder } from "./pages/Page";
import { RunPage } from "./pages/Run";
import { Connection, Gateway } from "./pages/Setup";
import { S } from "./strings";

function Routes() {
  const { pathname: path } = useRouter();
  switch (path) {
    case "/":
    case "/run":
      return <RunPage />;
    case "/calls":
      return <CallsPage id={null} />;
    case "/services":
      return <Services />;
    case "/markers":
      return <Placeholder title="Markers" />;
    case "/setup":
      return <Connection />;
    case "/setup/gateway":
      return <Gateway />;
    default: {
      const service = matchPath("/services/:slug", path);
      if (service) return <ServiceFrame slug={service.slug!} tab="resources" />;
      const ops = matchPath("/services/:slug/ops", path);
      if (ops) return <ServiceFrame slug={ops.slug!} tab="operations" />;
      const calls = matchPath("/services/:slug/calls", path);
      if (calls) return <ServiceFrame slug={calls.slug!} tab="calls" />;
      const op = matchPath("/services/:slug/ops/:op", path);
      if (op) return <ServiceFrame slug={op.slug!} tab="operations" op={op.op} />;
      // The Call's id is in the address, and the page stays mounted as it changes (the list keeps its place).
      const call = matchPath("/calls/:id", path);
      if (call && /^\d+$/.test(call.id!)) return <CallsPage id={Number(call.id)} />;
      return (
        <Page title={S.notFoundTitle}>
          <p className="muted">{S.notFoundText}</p>
        </Page>
      );
    }
  }
}

export function App() {
  return (
    <RouterProvider>
      <AnnounceProvider>
        <StatusProvider>
          <Shell>
            <Routes />
          </Shell>
        </StatusProvider>
      </AnnounceProvider>
    </RouterProvider>
  );
}
