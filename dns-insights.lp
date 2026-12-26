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
    <div class="container-fluid d-flex align-items-center justify-content-between gap-2 flex-wrap">
        <h1 class="mb-0">DNS Insights</h1>
        <div class="d-flex align-items-center gap-3 flex-wrap">
            <span class="small text-body-secondary" id="dns-updated" role="status">Loading insights...</span>
            <button type="button" class="btn btn-sm btn-outline-secondary text-nowrap" id="dns-refresh">
                <i class="fa fa-rotate-right me-1" aria-hidden="true"></i> Refresh
            </button>
        </div>
    </div>
</div>
<div class="app-content" id="dns-stats">
    <div class="container-fluid">
        <div class="alert alert-warning" id="dns-error" hidden role="alert"></div>
        <div class="card">
            <div class="card-body">
                <div class="nav-tabs-custom">
                    <ul class="nav nav-tabs mb-3" role="tablist" aria-label="DNS Insights">
                        <li class="nav-item" role="presentation">
                            <button type="button" class="nav-link active" id="advice-tab" data-bs-toggle="tab" data-bs-target="#dns-advice" role="tab" aria-selected="true" aria-controls="dns-advice">Recommendations <span id="dns-count" class="badge text-bg-secondary" hidden></span></button>
                        </li>
                        <li class="nav-item" role="presentation">
                            <button type="button" class="nav-link" id="upstream-tab" data-bs-toggle="tab" data-bs-target="#dns-upstreams" role="tab" aria-selected="false" aria-controls="dns-upstreams">Upstreams</button>
                        </li>
                        <li class="nav-item" role="presentation">
                            <button type="button" class="nav-link" id="cache-tab" data-bs-toggle="tab" data-bs-target="#dns-cache" role="tab" aria-selected="false" aria-controls="dns-cache">DNS &amp; cache</button>
                        </li>
                        <li class="nav-item" role="presentation">
                            <button type="button" class="nav-link" id="encryption-tab" data-bs-toggle="tab" data-bs-target="#dns-encryption" role="tab" aria-selected="false" aria-controls="dns-encryption">Encryption</button>
                        </li>
                        <li class="nav-item" role="presentation">
                            <button type="button" class="nav-link" id="analyze-tab" data-bs-toggle="tab" data-bs-target="#dns-analyze" role="tab" aria-selected="false" aria-controls="dns-analyze">Analyze traffic</button>
                        </li>
                    </ul>
                </div>
                <div class="tab-content">
                    <section class="tab-pane active" id="dns-advice" role="tabpanel" aria-labelledby="advice-tab" tabindex="0">
                        <div id="dns-findings"></div>
                        <div id="dns-history" class="mt-3"></div>
                    </section>
                    <section class="tab-pane" id="dns-upstreams" role="tabpanel" aria-labelledby="upstream-tab" tabindex="0">
                        <div class="d-flex justify-content-between align-items-center gap-2 flex-wrap mb-3">
                            <div class="form-check form-switch mb-0">
                                <input class="form-check-input" type="checkbox" role="switch" id="dns-details" aria-controls="dns-latency">
                                <label class="form-check-label" for="dns-details">Show details</label>
                            </div>
                            <select class="form-select form-select-sm" id="dns-server" aria-label="Upstream to analyze">
                                <option value="">All upstreams</option>
                            </select>
                        </div>
                        <div id="dns-latency"></div>
                    </section>
                    <section class="tab-pane" id="dns-cache" role="tabpanel" aria-labelledby="cache-tab" tabindex="0"></section>
                    <section class="tab-pane" id="dns-encryption" role="tabpanel" aria-labelledby="encryption-tab" tabindex="0"></section>
                    <section class="tab-pane" id="dns-analyze" role="tabpanel" aria-labelledby="analyze-tab" tabindex="0">
                        <p>Compare two periods to find slow or failed lookups.</p>
                        <div id="dns-investigate"></div>
                    </section>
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
<script src="<?=pihole.fileversion('scripts/js/dns-history.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/dns-statistics.js')?>"></script>
<? mg.include('scripts/lua/footer.lp','r')?>
