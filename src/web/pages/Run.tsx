import { useEffect } from "react";
import type { RunResponse } from "../../shared/calls";
import { Strip, StripList } from "../CallStrip";
import { formatTime } from "../format";
import { useMarkers } from "../markers";
import { Link } from "../router";
import { useRunOverview } from "../runFeed";
import { S } from "../strings";
import { Page } from "./Page";

/** Current run: the place the Console opens on. Failed Calls one click from the first screen. */
export function RunPage() {
  const { run, failed } = useRunOverview();
  useEffect(() => {
    document.title = `${S.currentRunTitle} · ${S.appName}`;
  }, []);

  if (!run) {
    return (
      <Page title={S.currentRunTitle}>
        {failed ? <p className="muted" role="alert">{S.runReadFailed}</p> : <p className="muted" role="status">{S.runReading}</p>}
      </Page>
    );
  }

  const sub = S.firstSeen(formatTime(run.run.startedAt));
  const hasEarlier = run.earlier.length > 0;
  if (run.calls === 0) {
    return (
      <Page title={S.currentRunTitle} sub={sub}>
        <div className="runpage" data-testid="run-empty">
          <p>{S.noCallsRecorded}</p>
          <div className="cards2">
            <section className="panel pad">
              <h2>{S.recordTitle}</h2>
              <p className="muted" style={{ margin: "6px 0 12px" }}>{S.recordText}</p>
              <Link to="/setup/gateway" className="btn primary">{S.setUpGateway}</Link>
            </section>
            <section className="panel pad">
              <h2>{S.lookTitle}</h2>
              <p className="muted" style={{ margin: "6px 0 12px" }}>{S.lookText}</p>
              <Link to="/services" className="btn">{S.openServices}</Link>
            </section>
          </div>
          {hasEarlier && <EarlierRuns run={run} />}
        </div>
      </Page>
    );
  }

  return (
    <Page title={S.currentRunTitle} sub={sub}>
      <div className="runpage" data-testid="run-page">
        <div className="grid2">
          <section className="panel pad" aria-labelledby="failed-title">
            <h2 id="failed-title">{S.failedCallsTitle}</h2>
            {run.failedCalls.length === 0 ? (
              <p className="muted">{S.noFailedCalls}</p>
            ) : (
              <StripList ids={run.failedCalls.map((c) => c.id)} selectedId={null}>
                {(tabbableId) => run.failedCalls.map((c) => <Strip key={c.id} call={c} selected={false} tabbable={c.id === tabbableId} />)}
              </StripList>
            )}
            <p>
              <Link to="/calls">{S.allCalls}</Link>
            </p>
          </section>
          <div style={{ display: "grid", gap: 16 }}>
            <Services run={run} />
            <LatestMarker />
          </div>
        </div>
        {hasEarlier && <EarlierRuns run={run} />}
      </div>
    </Page>
  );
}

function Services({ run }: { run: RunResponse }) {
  return (
    <section className="panel pad" aria-labelledby="seen-title">
      <h2 id="seen-title">{S.servicesSeen}</h2>
      {run.services.length === 0 ? (
        <p className="muted">{S.noServicesSeen}</p>
      ) : (
        <div className="tablewrap">
          <table className="t">
            <thead>
              <tr>
                <th scope="col">{S.serviceHeader}</th>
                <th scope="col">{S.lastCallHeader}</th>
              </tr>
            </thead>
            <tbody>
              {run.services.map((s) => (
                <tr key={s.slug}>
                  <td>
                    <Link to={`/services/${encodeURIComponent(s.slug)}`}>{s.sdkId}</Link>
                  </td>
                  <td>
                    {formatTime(s.lastAt)}
                    {s.lastRegion && s.lastRegion !== "us-east-1" ? `, ${s.lastRegion}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The Latest Marker panel. Markers arrive with ticket #13; `useMarkers` is the seam, and a Marker's page is its own. */
function LatestMarker() {
  const markers = useMarkers();
  const latest = markers.at(-1);
  return (
    <section className="panel pad" aria-labelledby="marker-title">
      <h2 id="marker-title">{S.latestMarker}</h2>
      {latest ? (
        <p>
          <Link to={`/markers/${encodeURIComponent(latest.id)}`}>{formatTime(latest.at)}</Link>
        </p>
      ) : (
        <p className="muted">{S.noMarker}</p>
      )}
    </section>
  );
}

/** A restart keeps the earlier run's Calls (A2): one row per earlier run that still has Calls. */
function EarlierRuns({ run }: { run: RunResponse }) {
  return (
    <section className="panel pad" aria-labelledby="earlier-title" data-testid="earlier-runs">
      <h2 id="earlier-title">{S.earlierRun}</h2>
      <div className="tablewrap">
        <table className="t" style={{ marginTop: 8 }}>
          <thead>
            <tr>
              <th scope="col">{S.runHeader}</th>
              <th scope="col">{S.callsHeader}</th>
              <th scope="col">{S.markersHeader}</th>
            </tr>
          </thead>
          <tbody>
            {run.earlier.map((e) => (
              <tr key={e.run.id}>
                <td>{S.earlierRunWhen(formatTime(e.run.startedAt), formatTime(e.lastAt))}</td>
                <td>
                  <Link to={`/calls?run=${e.run.id}`}>{S.showItsCalls}</Link>
                </td>
                <td>{S.markersEnded}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
