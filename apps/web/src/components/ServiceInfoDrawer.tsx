import { getEmulationDetails, type ServiceCatalogEntry } from '../state.js';

interface ServiceInfoDrawerProps {
  service: ServiceCatalogEntry;
  open: boolean;
}

export function ServiceInfoDrawer({ service, open }: ServiceInfoDrawerProps) {
  if (!open) return null;

  const details = getEmulationDetails(service);

  return (
    <section className="ec-info-panel" aria-label={`Service info for ${service.displayName}`}>
      <div className="ec-info-grid">
        <div>
          <div className="ec-meta-label">Emulation Mode</div>
          <div className="ec-meta-value">{service.emulationMode}</div>
        </div>
        <div>
          <div className="ec-meta-label">Endpoint Prefix</div>
          <div className="ec-meta-value">{service.endpointPrefix}</div>
        </div>
        <div>
          <div className="ec-meta-label">CLI Prefix</div>
          <div className="ec-meta-value">aws {service.cliPrefix}</div>
        </div>
        <div>
          <div className="ec-meta-label">Protocol</div>
          <div className="ec-meta-value">{service.protocol}</div>
        </div>
        <div>
          <div className="ec-meta-label">Operations</div>
          <div className="ec-meta-value">{service.operationCount}</div>
        </div>
      </div>

      <div className="ec-info-sections">
        <div>
          <h3 className="ec-info-heading">What Works Locally</h3>
          <ul className="ec-info-list">
            {details.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="ec-info-heading">Limitations &amp; Guardrails</h3>
          <ul className="ec-info-list">
            {details.limitations.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
