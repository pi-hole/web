<? --[[
*  Pi-hole: A black hole for Internet advertisements
*  (c) 2017 Pi-hole, LLC (https://pi-hole.net)
*  Network-wide ad blocking via your own hardware.
*
*  This file is copyright under the latest version of the EUPL.
*  Please see LICENSE file for your rights under this license.
--]]

indexpage = true
mg.include('scripts/lua/header_authenticated.lp','r')
?>
<div class="app-content">
    <div class="container-fluid">

        <!-- Small boxes (Stat box) -->
        <div class="row">
            <div class="col-lg-3 col-6">
                <!-- small box -->
                <div class="small-box text-bg-info no-user-select" id="total_queries">
                    <div class="inner" title="Total number of queries">
                        <p>Total Queries</p>
                        <h3 class="statistic"><span id="dns_queries">---</span></h3>
                    </div>
                    <div class="small-box-icon">
                        <i class="fas fa-globe-americas"></i>
                    </div>
                    <a href="network" class="small-box-footer">
                        <span class="small-box-footer-text"><span id="active_clients">-</span> active clients</span> <i class="fa fa-arrow-circle-right"></i>
                    </a>
                </div>
            </div>
            <!-- ./col -->
            <div class="col-lg-3 col-6">
                <!-- small box -->
                <div class="small-box text-bg-danger no-user-select">
                    <div class="inner">
                        <p>Queries Blocked</p>
                        <h3 class="statistic"><span id="blocked_queries">---</span></h3>
                    </div>
                    <div class="small-box-icon">
                        <i class="fas fa-hand-paper"></i>
                    </div>
                    <a href="queries?upstream=blocklist" class="small-box-footer">
                        <span class="small-box-footer-text">List blocked queries</span> <i class="fa fa-arrow-circle-right"></i>
                    </a>
                </div>
            </div>
            <!-- ./col -->
            <div class="col-lg-3 col-6">
                <!-- small box -->
                <div class="small-box text-bg-warning no-user-select">
                    <div class="inner">
                        <p>Percentage Blocked</p>
                        <h3 class="statistic"><span id="percent_blocked">---</span></h3>
                    </div>
                    <div class="small-box-icon">
                        <i class="fas fa-chart-pie"></i>
                    </div>
                    <a href="queries?upstream=" class="small-box-footer">
                        <span class="small-box-footer-text">List all queries</span> <i class="fa fa-arrow-circle-right"></i>
                    </a>
                </div>
            </div>
            <!-- ./col -->
            <div class="col-lg-3 col-6">
                <!-- small box -->
                <div class="small-box text-bg-success no-user-select">
                    <div class="inner">
                        <p>Domains on Lists</p>
                        <h3 class="statistic"><span id="gravity_size">---</span></h3>
                    </div>
                    <div class="small-box-icon">
                        <i class="fas fa-list-alt"></i>
                    </div>
                    <a href="groups-lists" class="small-box-footer">
                        <span class="small-box-footer-text">Manage lists</span> <i class="fa fa-arrow-circle-right"></i>
                    </a>
                </div>
            </div>
            <!-- ./col -->
        </div>

        <div class="row">
            <div class="col-md-12">
                <div class="card" id="queries-over-time">
                    <div class="card-header">
                        <h3 class="card-title">Total queries</h3>
                        <button class="btn btn-sm btn-secondary float-end zoom-reset" data-sel="reset-history"><i class="fas fa-undo"></i>&nbsp;Reset zoom</button>
                        <span class="float-end zoom-info" data-bs-toggle="tooltip" title="You can zoom this graph by either holding down the [Ctrl] key and using your mouse wheel or by using the &quot;pinch&quot; multi-touch gesture. You can furthermore click and drag to pan the graph."><i class="fa fa-info-circle"></i></span>
                    </div>
                    <div class="card-body">
                        <div class="chart" style="width: 100%; height: 180px">
                            <canvas id="queryOverTimeChart"></canvas>
                        </div>
                    </div>
                    <div class="overlay">
                        <i class="fa fa-sync fa-spin"></i>
                    </div>
                    <!-- /.card-body -->
                </div>
            </div>
        </div>
        <div class="row">
            <div class="col-md-12">
                <div class="card" id="clients">
                    <div class="card-header">
                        <h3 class="card-title">Client activity</h3>
                        <button class="btn btn-sm btn-secondary float-end zoom-reset" data-sel="reset-clients"><i class="fas fa-undo"></i>&nbsp;Reset zoom</button>
                        <span class="float-end zoom-info" data-bs-toggle="tooltip" title="You can zoom this graph by either holding down the [Ctrl] key and using your mouse wheel or by using the &quot;pinch&quot; multi-touch gesture. You can furthermore click and drag to pan the graph."><i class="fa fa-info-circle"></i></span>
                    </div>
                    <div class="card-body">
                        <div class="chart" style="width: 100%; height: 180px">
                            <canvas id="clientsChart" class="no-user-select"></canvas>
                        </div>
                    </div>
                    <div class="overlay">
                        <i class="fa fa-sync fa-spin"></i>
                    </div>
                    <!-- /.card-body -->
                </div>
            </div>
        </div>

        <div class="row">
            <? for _, chart in ipairs({{"query-types", "Query types"}, {"query-destinations", "Query destinations"}}) do ?>
            <div class="col-lg-6">
                <div class="card query-breakdown" id="<?=chart[1]?>">
                    <div class="card-header d-flex flex-wrap align-items-center gap-2">
                        <h3 class="card-title me-auto"><?=chart[2]?></h3>
                        <small class="text-body-secondary text-end"></small>
                    </div>
                    <ul class="card-body list-unstyled mb-0" aria-label="<?=chart[2]?>"></ul>
                    <div class="overlay">
                        <i class="fa fa-sync fa-spin"></i>
                    </div>
                </div>
            </div>
            <? end ?>
        </div>
        <template id="query-share">
            <li class="query-share">
                <div><a class="fw-semibold"></a> <small class="text-body-secondary d-inline-block"></small></div>
                <span></span>
                <strong class="fw-semibold"></strong>
                <div class="progress" aria-hidden="true"><div class="progress-bar"></div></div>
            </li>
        </template>

        <? if pihole.boxedlayout() then tablelayout = 'col-md-6' else  tablelayout = 'col-md-6 col-lg-6' end ?>
        <div class="row">
            <?
            local lists = {
                {"domain-frequency", "Top permitted domains", "Domain", "Of all"},
                {"ad-frequency", "Top blocked domains", "Domain", "Of blocked"},
                {"client-frequency", "Top clients", "Client", "Of all"},
                {"client-frequency-blocked", "Top clients by blocked queries", "Client", "Of blocked"}
            }
            for _, list in ipairs(lists) do ?>
            <div class="<?=tablelayout?>">
                <div class="card query-ranking" id="<?=list[1]?>">
                    <div class="card-header">
                        <h3 class="card-title"><?=list[2]?></h3>
                    </div>
                    <div class="card-body py-2">
                        <table class="table table-sm table-hover align-middle mb-0">
                            <thead>
                                <tr>
                                    <th scope="col"><?=list[3]?></th>
                                    <th scope="col">Queries</th>
                                    <th scope="col"><?=list[4]?></th>
                                </tr>
                            </thead>
                            <tbody></tbody>
                        </table>
                    </div>
                    <div class="overlay">
                        <i class="fa fa-sync fa-spin"></i>
                    </div>
                </div>
            </div>
            <? end ?>
        </div>

        <template id="ranking-row">
            <tr>
                <td><a></a></td>
                <td></td>
                <td>
                    <div class="d-flex align-items-center justify-content-end gap-2">
                        <div class="progress flex-grow-1 d-none d-sm-flex" aria-hidden="true"><div class="progress-bar"></div></div>
                        <span></span>
                    </div>
                </td>
            </tr>
        </template>

    </div><!-- /.container-fluid -->
</div><!-- /.app-content -->

<script src="<?=pihole.fileversion('scripts/js/charts.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/index.js')?>"></script>

<? mg.include('scripts/lua/footer.lp','r')?>
