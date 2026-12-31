<? --[[
*  Pi-hole: A black hole for Internet advertisements
*  (c) 2017 Pi-hole, LLC (https://pi-hole.net)
*  Network-wide ad blocking via your own hardware.
*
*  This file is copyright under the latest version of the EUPL.
*  Please see LICENSE file for your rights under this license.
* ]]--

-- Iterate over the array mg.request_info.http_headers and check if there is an 'X-Forwarded-For' header
x_forwarded_for = ""
for k,v in pairs(mg.request_info.http_headers) do
    if k:lower() == "x-forwarded-for" then
        x_forwarded_for = mg.base64_encode(v)
        break
    end
end
?>

    </main><!-- /.app-main -->

    <!-- Blocking timers, including those started elsewhere -->
    <div class="modal fade" id="customDisableModal" tabindex="-1" aria-labelledby="customDisableModalLabel">
        <div class="modal-dialog modal-dialog-scrollable">
            <div class="modal-content">
                <div class="modal-header">
                    <h4 class="modal-title text-break" id="customDisableModalLabel">Blocking timer</h4>
                    <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
                </div>
                <div class="modal-body">
                    <ul id="blocking-list" aria-label="Active timers" class="list-group list-group-flush"></ul>
                    <div class="text-center" id="blocking-off" hidden>
                        <p>Blocking is off for everyone.</p>
                        <button type="button" class="btn btn-primary">Enable blocking</button>
                    </div>
                    <form id="blocking-form">
                        <div id="blocking-targets" class="blocking-targets">
                            <div class="btn-group w-100" role="group" aria-label="Who">
                                <input type="radio" class="btn-check" name="blocking-scope" id="target-everyone" value="everyone" autocomplete="off" checked>
                                <label class="btn btn-outline-primary" for="target-everyone">Everyone</label>
                                <input type="radio" class="btn-check" name="blocking-scope" id="target-me" value="me" autocomplete="off" hidden>
                                <label class="btn btn-outline-primary" for="target-me" hidden>Just me</label>
                                <input type="radio" class="btn-check" name="blocking-scope" id="target-group" value="group" autocomplete="off" hidden>
                                <label class="btn btn-outline-primary" for="target-group" hidden>Group</label>
                                <input type="radio" class="btn-check" name="blocking-scope" id="target-client" value="client" autocomplete="off" hidden>
                                <label class="btn btn-outline-primary" for="target-client" hidden>Client</label>
                            </div>
                            <select class="form-select mt-2" id="blocking-group" aria-label="Group" hidden></select>
                            <select class="form-select mt-2" id="blocking-client" aria-label="Client" hidden></select>
                        </div>
                        <div class="blocking-dial" id="blocking-dial">
                            <svg viewBox="0 0 240 240" aria-hidden="true">
                                <circle class="dial-track" cx="120" cy="120" r="108"></circle>
                                <circle class="dial-turns" cx="120" cy="120" r="108"></circle>
                                <circle class="dial-arc" cx="120" cy="120" r="108" pathLength="60"></circle>
                                <circle class="dial-ticks" cx="120" cy="120" r="93" pathLength="60"></circle>
                                <circle class="dial-ticks dial-marks" cx="120" cy="120" r="91" pathLength="12"></circle>
                                <g class="dial-knob"><circle cx="120" cy="12" r="10"></circle></g>
                            </svg>
                            <div class="dial-time">
                                <div class="dial-digits">
                                    <input type="text" inputmode="numeric" maxlength="3" id="dial-major" aria-labelledby="dial-major-label" autocomplete="off"><span id="dial-major-label"></span>
                                    <input type="text" inputmode="numeric" maxlength="2" id="dial-minor" aria-labelledby="dial-minor-label" autocomplete="off"><span id="dial-minor-label"></span>
                                </div>
                                <div class="small text-body-secondary" id="dial-end"></div>
                                <div class="btn-group btn-group-sm dial-unit" role="group" aria-label="One turn of the dial">
                                    <input type="radio" class="btn-check" name="dial-unit" id="dial-hours" value="hours" autocomplete="off">
                                    <label class="btn btn-outline-secondary" for="dial-hours">hrs/min</label>
                                    <input type="radio" class="btn-check" name="dial-unit" id="dial-minutes" value="minutes" autocomplete="off">
                                    <label class="btn btn-outline-secondary" for="dial-minutes">min/sec</label>
                                </div>
                            </div>
                        </div>
                        <div class="d-flex justify-content-center gap-2" id="dial-shortcuts"></div>
                        <div class="d-grid gap-2 mt-4">
                            <button type="submit" class="btn btn-primary btn-lg" id="pihole-disable-custom"></button>
                            <button type="submit" class="btn btn-outline-primary d-none" id="blocking-on"></button>
                        </div>
                    </form>
                    <div class="text-danger mt-2" id="blocking-error" role="alert"></div>
                </div>
            </div>
        </div>
    </div>

    <footer class="app-footer">
        <div class="row">
            <div class="col-12 text-center">
                <strong><a href="https://pi-hole.net/donate/" rel="noopener noreferrer" target="_blank"><i class="fa fa-heart text-red"></i> Donate</a></strong> if you found this useful.
            </div>
        </div>

        <div class="row version-info">
            <div class="col-12 text-center d-flex justify-content-center flex-wrap">
                <ul class="list-inline small m-0" id="versions"></ul>
                <p class="mt-3 mb-0" id="update-hint"></p>
            </div>
        </div>
    </footer>

</div>
<!-- ./app-wrapper -->
<script src="<?=pihole.fileversion('scripts/js/footer.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/blocking-timer.js')?>"></script>

<div id="advanced-info-data" style="display: none;" data-starttime="<?=starttime?>" data-endtime="<?=mg.time(true)?>" data-client-ip="<?=mg.request_info.remote_addr?>" data-xff="<?=x_forwarded_for?>"></div>
</body>
</html>
