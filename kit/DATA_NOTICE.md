# Data and attribution

## Steel plant measurements

V E, S., Shin, C., & Cho, Y. (2021). *Steel Industry Energy Consumption* [Dataset]. UCI Machine Learning Repository. [DOI 10.24432/C52G8C](https://doi.org/10.24432/C52G8C). [Repository record](https://archive.ics.uci.edu/dataset/851/steel+industry+energy+consumption).

The authors license these data under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/). The license applies to the source measurements wherever they appear here. The repository's MIT software license does not replace it. No endorsement by the authors, UCI or AEMO is implied.

**Changes made by MeterTrace**. We use only the `Usage_kWh` column. The test runner converts values with decimal arithmetic to integer Wh and groups them in file order into 365 blocks of 96. We map the positions onto a synthetic calendar at a fixed UTC+10 offset. We simulate identifiers, register assignments, quality labels, work orders, mistakes and omissions. We do not treat the source dates as evidence of Australian market events.

The second block of 96 readings is redistributed as a simulated single-channel file in [the judge kit](https://github.com/chenju0918-crypto/metertrace/blob/main/judge-kit/industrial-actual-profile.csv), [the sample constant](https://github.com/chenju0918-crypto/metertrace/blob/main/src/domain/industrialProfile.ts), the Forge sample, offline replay and associated screenshots and demonstration. The full archive remains at UCI. [Processing details and results](https://github.com/chenju0918-crypto/metertrace/blob/main/docs/INDUSTRIAL.md).

The SHA-256 digest of the source file `Steel_industry_data.csv` is `9b1cee6f9cb9cd9df2b95814ca90a9a2ff15b7f5f1fba0fae3c643e82072eacc`.

## Other fixtures

The Riverside work order, meter and channel identifiers, Jira drill content, default replay, overlapping schedules, time-zone exercise and missing-file examples are simulated. They convey no customer identities, invoices, tariff data or real operational incident. Jira statuses, timestamps and transition outcomes in the [test report](https://github.com/chenju0918-crypto/metertrace/blob/main/docs/LIVE_TEST.md) came from an installed test site.

## Software licenses

Project code is [MIT](https://github.com/chenju0918-crypto/metertrace/blob/main/LICENSE). Open-source components retain their own licenses. The replay builder embeds notices for the bundled React runtime, Lucide icons and IBM Plex fonts in the standalone HTML. See [the builder](https://github.com/chenju0918-crypto/metertrace/blob/main/frontend/scripts/offline.mjs) and the two package lockfiles for the app and web interface.
