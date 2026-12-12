<? --[[
*  Pi-hole: A black hole for Internet advertisements
*  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
*  Network-wide ad blocking via your own hardware.
*
*  This file is copyright under the latest version of the EUPL.
*  Please see LICENSE file for your rights under this license.
--]]

mg.include('scripts/lua/header_authenticated.lp','r')

-- Page title and level selector
PageTitle = "Cluster Settings"
?>
<? mg.include('scripts/lua/settings_header.lp','r') ?>
<div class="app-content">
    <div class="container-fluid settings-level-expert d-none">

        <div class="row" id="cluster-error" hidden>
            <div class="col-12">
                <div class="alert alert-warning">Cluster status not available, retrying</div>
            </div>
        </div>

        <!-- Not in a cluster: join one, or create the first -->
        <div class="row" id="cluster-disabled" hidden>
            <div class="col-12">
                <div class="card">
                    <div class="card-header">
                        <h3 class="card-title">Join a cluster</h3>
                        <div class="card-header-options">
                            <button type="button" class="btn btn-sm btn-secondary" id="join-scan">
                                <i class="fa-solid fa-magnifying-glass"></i> Scan the network
                            </button>
                        </div>
                    </div>
                    <div class="card-body">
                        <p class="text-body-secondary">
                            Keep the settings and lists of several Pi-holes in sync.
                            <a href="https://docs.pi-hole.net/ftldns/cluster/" rel="noopener" target="_blank">Learn more</a>
                        </p>
                        <div id="join-insecure" class="alert alert-warning" hidden>
                            Open this page over <code>https://</code> to join.
                        </div>
                        <div id="join-found" class="list-group mb-3"></div>
                        <div class="row g-2">
                            <div class="col-md-6">
                                <label class="form-label mb-1" for="join-url">Pi-hole to join</label>
                                <input type="text" class="form-control" id="join-url"
                                        placeholder="https://192.168.0.5">
                            </div>
                            <div class="col-md-3">
                                <label class="form-label mb-1" for="join-password">Its password</label>
                                <input type="password" class="form-control" id="join-password"
                                        autocomplete="off">
                            </div>
                            <div class="col-md-3">
                                <label class="form-label mb-1" for="join-totp">Its two-factor code</label>
                                <input type="text" class="form-control" id="join-totp"
                                        autocomplete="off" inputmode="numeric" placeholder="Only if it has one">
                            </div>
                            <div class="col-12">
                                <label class="form-label mb-1" for="join-pin">Its fingerprint</label>
                                <input type="text" class="form-control font-monospace" id="join-pin"
                                        autocomplete="off">
                                <div class="form-text" id="join-pin-note">Shown on its Cluster settings page</div>
                            </div>
                            <div class="col-12">
                                <button type="button" class="btn btn-primary" id="join-go">Join</button>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Offered only when the scan found no cluster to join -->
                <div class="card" id="create-card" hidden>
                    <div class="card-header">
                        <h3 class="card-title">Create a new cluster</h3>
                    </div>
                    <div class="card-body">
                        <p class="text-body-secondary">Only for the first Pi-hole.</p>
                        <label class="form-label mb-1" for="create-self">This Pi-hole's address</label>
                        <div class="input-group" style="max-width:30rem">
                            <input type="text" class="form-control" id="create-self"
                                    placeholder="https://192.168.0.5">
                            <button class="btn btn-primary" type="button" id="create-go">
                                Create cluster
                            </button>
                        </div>
                        <div class="form-text" id="create-hint">How the other Pi-holes will reach this one</div>
                    </div>
                </div>
            </div>
        </div>

        <div id="cluster-body" hidden>

            <div class="row" id="cluster-not-running" hidden>
                <div class="col-12">
                    <div class="alert alert-warning">
                        <strong>Clustering is not running.</strong>
                        <span id="cluster-not-running-why"></span>
                    </div>
                </div>
            </div>

            <div class="row">
                <div class="col-12">
                    <div class="card">
                        <div class="card-body">
                            <svg id="cluster-topology" class="w-100" role="group" aria-label="Cluster"></svg>
                            <p class="text-body-secondary small text-center mb-0">Select a Pi-hole for details</p>
                            <div id="cluster-details" class="border-top mt-3 pt-3" hidden></div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="row">
                <div class="col-12">
                    <div class="card" id="pin-card" hidden>
                        <div class="card-body py-2 d-flex flex-wrap align-items-center gap-2">
                            <span><i class="fa-solid fa-fingerprint"></i>
                                <strong>This Pi-hole's fingerprint</strong></span>
                            <code id="node-pin" class="user-select-all"></code>
                            <span class="text-body-secondary small ms-auto">Needed to join through this Pi-hole</span>
                        </div>
                    </div>
                </div>
            </div>

            <div class="row">
                <div class="col-lg-8 mb-4">
                    <div class="card h-100 m-0">
                        <div class="card-header"><h3 class="card-title">Failover</h3></div>
                        <div class="card-body">
                            <div class="form-check form-switch mb-3">
                                <input class="form-check-input" type="checkbox" role="switch"
                                        id="toggle-failover">
                                <label class="form-check-label" for="toggle-failover">
                                    <strong>DHCP failover</strong><br>
                                    <span class="text-body-secondary small">Another Pi-hole takes over DHCP when one fails</span>
                                </label>
                            </div>
                            <label class="form-label mb-1" for="vip-address">Virtual IP address</label>
                            <div class="input-group" style="max-width:30rem">
                                <input type="text" class="form-control" id="vip-address" placeholder="none">
                                <button class="btn btn-outline-secondary" type="button" id="vip-suggest">
                                    Suggest
                                </button>
                            </div>
                            <div class="form-text" id="vip-note"></div>
                            <button type="button" class="btn btn-primary mt-3" id="cluster-save">
                                <i class="fa-solid fa-fw fa-floppy-disk"></i>&nbsp;Save & Apply
                            </button>
                        </div>
                    </div>
                </div>

                <div class="col-lg-4 mb-4">
                    <div class="card border-danger h-100 m-0">
                        <div class="card-header"><h3 class="card-title">Leave the cluster</h3></div>
                        <div class="card-body d-flex flex-column">
                            <p class="text-body-secondary small">Settings and lists stay as they are</p>
                            <button class="btn btn-outline-danger mt-auto align-self-start"
                                    type="button" id="leave-go">
                                Leave
                            </button>
                        </div>
                    </div>
                </div>
            </div>

        </div>
    </div><!-- /.container-fluid -->
</div><!-- /.app-content -->

<script src="<?=pihole.fileversion('vendor/bootstrap5-toggle/bootstrap5-toggle.jquery.min.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/settings-cluster.js')?>"></script>

<? mg.include('scripts/lua/footer.lp','r')?>
