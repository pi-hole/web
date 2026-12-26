<? --[[
*  Pi-hole: A black hole for Internet advertisements
*  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
*  Network-wide ad blocking via your own hardware.
*
*  This file is copyright under the latest version of the EUPL.
*  Please see LICENSE file for your rights under this license.
--]]

mg.include('scripts/lua/header_authenticated.lp','r')
?>
<div class="app-content-header">
    <div class="container-fluid d-flex align-items-center gap-3 flex-wrap">
        <h1 class="mb-0">Analyze traffic</h1>
        <a class="btn btn-sm btn-outline-secondary" href="<?=webhome?>dns/insights">DNS Insights</a>
    </div>
</div>
<div class="app-content" id="dns-stats">
    <div class="container-fluid">
        <div class="card">
            <div class="card-body">
                <p>Compare two periods to find slow or failed lookups.</p>
                <div id="dns-investigate">
                    <p role="status"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading...</p>
                </div>
            </div>
        </div>
    </div>
</div>
<script src="<?=pihole.fileversion('scripts/js/dns-insights.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/dns-ui.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/dns-traffic.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/dns-failures.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/dns-diagnostics.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/dns-investigation.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/dns-analysis.js')?>"></script>
<? mg.include('scripts/lua/footer.lp','r')?>
