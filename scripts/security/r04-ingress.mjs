// Print the ingress section only. Does not publish a route, read credentials or start a tunnel.
import { parsePilot } from '../../server/authorization/pilot.ts';
const auth = parsePilot(process.env.WFC_CABLE_PILOT).authentication;
if (auth.mode !== 'entra') throw Error('Corporate pilot settings required');
const port = process.env.WFC_PILOT_PORT ?? '5184';
if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) throw Error('Invalid origin port');
const hostname = new URL(auth.origin).hostname;
const config = {
  ingress: [
    {
      hostname,
      service: 'https://127.0.0.1:' + port,
      originRequest: {
        httpHostHeader: hostname,
        originServerName: hostname,
        noTLSVerify: false,
        ...(process.env.WFC_PILOT_CA_POOL ? { caPool: process.env.WFC_PILOT_CA_POOL } : {}),
        access: { required: true, teamName: auth.access.team, audTag: [auth.access.audience] },
      },
    },
    { service: 'http_status:404' },
  ],
};
console.log(JSON.stringify(config, null, 2));
