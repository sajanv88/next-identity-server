import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@nuvui/table/table";
import "./compare.scss";

/** Each row: what's compared, then this server, then the usual hosted service. */
const ROWS = [
  [
    "Where accounts live",
    "Your PostgreSQL, in the region and network you choose",
    "The vendor's cloud",
  ],
  [
    "What it costs",
    "Nothing: MIT licensed. You pay for the servers it runs on",
    "Per monthly active user, usually more for B2B features",
  ],
  [
    "Enterprise SSO and SCIM",
    "Included, for every customer company",
    "Often a higher plan, sometimes priced per connection",
  ],
  ["Source code", "Open: read it, audit it, change it", "Closed"],
  [
    "Sign-in pages",
    "On your domain, with your name, logo and theme",
    "Hosted pages, branded within the vendor's limits",
  ],
  [
    "AI agents and MCP",
    "Built in: self-registering clients, resource metadata, token exchange",
    "Varies by vendor",
  ],
  [
    "Keeping it running",
    "Yours: upgrades are a Helm chart version, backups are your database's",
    "The vendor's",
  ],
];

export function Compare() {
  return (
    <section className="section" id="why" aria-labelledby="why-title">
      <div className="section__inner">
        <div className="section__intro">
          <p className="section__eyebrow">Why self-host</p>
          <h2 className="section__title" id="why-title">
            The control of building it yourself, without building it
          </h2>
          <p className="section__lead">
            Identity is the one service every other one depends on. Here's what changes when it runs
            next to them, and what you take on.
          </p>
        </div>
        <TableContainer className="compare">
          <Table aria-label="Next-Identity Server compared with a hosted identity provider">
            <TableHeader>
              <TableRow>
                <TableHead>
                  <span className="compare__corner">Compared</span>
                </TableHead>
                <TableHead>Next-Identity Server</TableHead>
                <TableHead>A typical hosted provider</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ROWS.map(([topic, ours, theirs]) => (
                <TableRow key={topic}>
                  <TableCell rowHeader className="compare__topic">
                    {topic}
                  </TableCell>
                  <TableCell className="compare__ours">{ours}</TableCell>
                  <TableCell className="compare__theirs">{theirs}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </div>
    </section>
  );
}
