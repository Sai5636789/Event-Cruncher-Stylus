// Centralized destination URLs for True Digital Poiesis (TDP)
//
// The three ports match the request to UF IT:
//   3000  Event Cruncher Stylus (ECS)      https://ecs.rc.ufl.edu
//   3001  Grammar Cruncher (GC)            https://grammar-cruncher.rc.ufl.edu
//   3003  TDP landing page (the sign-in)   https://language-tools.rc.ufl.edu
// Locally each one is its own address, so the links go to the other ports. In production every hostname serves the
// whole platform (GC under /grammar/), so the links stay on the address the student is already using.

const { protocol, hostname, port } = window.location;
const local = ['localhost', '127.0.0.1'].includes(hostname);
const at = localPort => `${protocol}//${hostname}:${localPort}`;

export const LOCAL_PORTS = { ecs: '3000', gc: '3001', landing: '3003' };

const appConfig = {
  // ECS entry point
  ECS_URL: local && port !== LOCAL_PORTS.ecs ? `${at(LOCAL_PORTS.ecs)}/start` : '/start',

  // The landing page, where the one sign-in happens.
  LANDING_URL: local ? `${at(LOCAL_PORTS.landing)}/` : '/',

  // Dedicated Recording Space path
  RECORDING_SPACE_URL: '/recording-space',

  // Grammar Cruncher student application (with the Recording Space).
  GC_URL: process.env.REACT_APP_GC_URL || (local ? `${at(LOCAL_PORTS.gc)}/` : '/grammar/'),

  // Locally, the ECS port opens ECS itself rather than the landing page.
  ROOT_OPENS_ECS: local && port === LOCAL_PORTS.ecs,
};

export default appConfig;
