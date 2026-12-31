<? --[[
*  Pi-hole: A black hole for Internet advertisements
*  (c) 2023 Pi-hole, LLC (https://pi-hole.net)
*  Network-wide ad blocking via your own hardware.
*
*  This file is copyright under the latest version of the EUPL.
*  Please see LICENSE file for your rights under this license.
--]]

mg.include('scripts/lua/header_authenticated.lp','r')

-- Page title and level selector
PageTitle = "DNS Settings"
?>
<? mg.include('scripts/lua/settings_header.lp','r') ?>
<div class="app-content">
    <div class="container-fluid">
        <div class="row">
            <div class="col-lg-6">
                <div class="card card-warning card-outline">
                    <div class="card-header">
                        <h1 class="card-title" data-configkeys="dns.upstreams" id="lblDNSupstreams">Upstream DNS Servers</h1>
                    </div>
                    <div class="card-body">
                        <div class="row">
                            <div class="col-sm-12">
                                <div class="nav-tabs-custom" id="DNSupstreamTabs">
                                    <ul class="nav nav-tabs" role="tablist">
                                        <li class="nav-item" role="presentation">
                                            <a href="#tab-upstreams-plain" class="nav-link active" aria-controls="tab-upstreams-plain" aria-expanded="true" role="tab" data-bs-toggle="tab">Plain <span class="badge text-bg-primary" id="upstreams-count-plain" style="display: none;"></span></a>
                                        </li>
                                        <li class="nav-item" role="presentation">
                                            <a href="#tab-upstreams-dot" class="nav-link" aria-controls="tab-upstreams-dot" aria-expanded="false" role="tab" data-bs-toggle="tab">DoT <span class="badge text-bg-primary" id="upstreams-count-dot" style="display: none;"></span></a>
                                        </li>
                                        <li class="nav-item" role="presentation">
                                            <a href="#tab-upstreams-doh" class="nav-link" aria-controls="tab-upstreams-doh" aria-expanded="false" role="tab" data-bs-toggle="tab">DoH <span class="badge text-bg-primary" id="upstreams-count-doh" style="display: none;"></span></a>
                                        </li>
                                    </ul>
                                    <div class="tab-content">
                                        <div id="tab-upstreams-plain" class="tab-pane active fade show">
                                            <table class="table table-striped table-bordered upstream-servers-table">
                                                <thead>
                                                    <tr>
                                                        <th colspan="2">IPv4</th>
                                                        <th colspan="2">IPv6</th>
                                                        <th class="server-names">Name</th>
                                                    </tr>
                                                </thead>
                                                <tbody id="DNSupstreamsTable-plain">
                                                </tbody>
                                            </table>
                                        </div>
                                        <div id="tab-upstreams-dot" class="tab-pane fade">
                                            <table class="table table-striped table-bordered upstream-servers-table">
                                                <thead>
                                                    <tr>
                                                        <th>IPv4</th>
                                                        <th>IPv6</th>
                                                        <th class="server-names">Name</th>
                                                    </tr>
                                                </thead>
                                                <tbody id="DNSupstreamsTable-dot">
                                                </tbody>
                                            </table>
                                        </div>
                                        <div id="tab-upstreams-doh" class="tab-pane fade">
                                            <table class="table table-striped table-bordered upstream-servers-table">
                                                <thead>
                                                    <tr>
                                                        <th>IPv4</th>
                                                        <th>IPv6</th>
                                                        <th class="server-names">Name</th>
                                                    </tr>
                                                </thead>
                                                <tbody id="DNSupstreamsTable-doh">
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </div>
                                <p>ECS (Extended Client Subnet) defines a mechanism for recursive resolvers to send partial client IP address information to authoritative DNS name servers. Content Delivery Networks (CDNs) and latency-sensitive services use this to give geo-located responses when responding to name lookups coming through public DNS resolvers. <em>Note that ECS may result in reduced privacy.</em></p>
                            </div>
                            <div class="col-sm-12">
                                <div class="card collapsed-card" id="custom-servers-box">
                                    <div class="card-header pointer" data-lte-toggle="card-collapse">
                                        <h3 class="card-title">Custom DNS servers <span id="custom-servers-title"></span></h3>
                                        <div class="card-tools float-end">
                                            <button type="button" class="btn btn-tool">
                                                <i data-lte-icon="expand" class="fa fa-plus"></i>
                                                <i data-lte-icon="collapse" class="fa fa-minus"></i>
                                            </button>
                                        </div>
                                    </div>
                                    <div class="card-body">
                                        <p>Use this list to add your own custom DNS servers. Servers selected in the table above are configured separately and are not shown here. The expected format is one server per line in form of <code>IP#port</code>, where the <code>port</code> is optional. If given, it has to be separated by a hash <code>#</code> from the address (e.g. <code>127.0.0.1#5335</code> for a local <code>unbound</code> instance running on port <code>5335</code>). The port defaults to 53 if omitted.</p>
                                        <textarea class="form-control" rows="3" id="DNSupstreamsTextfield" data-key="dns.upstreams" placeholder="Enter upstream DNS servers, one per line" style="resize: vertical;"></textarea>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="overlay" id="dns-upstreams-overlay">
                            <i class="fa fa-sync fa-spin"></i>
                        </div>
                    </div>
                </div>
                <div class="card card-warning card-outline settings-level-expert d-none">
                    <div class="card-header">
                        <h3 class="card-title" data-configkeys="dns.domain.name dns.expandHosts">DNS domain settings</h3>
                    </div>
                    <div class="card-body">
                        <div class="row">
                            <div class="col-md-12">
                                <label>Pi-hole domain name</label>
                                <div class="mb-3">
                                    <div class="input-group">
                                        <span class="input-group-text">Domain</span>
                                        <input type="text" class="form-control" id="dns.domain.name" data-key="dns.domain.name" value="">
                                    </div>
                                </div>
                                <p>The DNS domains for your Pi-hole. This DNS domain is purely local. FTL may answer queries from its local cache and configuration but *never* forwards any requests upstream *unless* you have configured a dns.revServer exactly for this domain. If no domain is specified and you are using Pi-hole's DHCP server, then any hostnames with a domain part (i.e., with a period) will be disallowed. If a domain is specified, then hostnames with a domain parts matching the domain here are allowed. In addition, when a suffix is set then hostnames without a domain part have the suffix added as an optional domain part.</p>
                                <div class="form-check">
                                    <input class="form-check-input" type="checkbox" id="dns.expandHosts" data-key="dns.expandHosts" title="domain-needed">
                                    <label class="form-check-label" for="dns.expandHosts"><strong>Expand hostnames</strong></label>
                                    <p class="help-block">If set, the domain is added to simple names (without a period) in /etc/hosts in the same way as for DHCP-derived names.</p>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="card card-warning card-outline settings-level-expert d-none">
                    <div class="card-header">
                        <h3 class="card-title" data-configkeys="dns.rateLimit.count dns.rateLimit.interval">Rate-limiting</h3>
                    </div>
                    <div class="card-body">
                        <div class="row">
                            <div class="col-lg-12">
                                <p>Block clients making more than <input type="number" id="dns.rateLimit.count" data-key="dns.rateLimit.count" data-type="integer" value="" min="0" step="10" style="width: 5em;"> queries within
                                    <input type="number" id="dns.rateLimit.interval" data-key="dns.rateLimit.interval" data-type="integer" value="" min="0" step="10" style="width: 4em;"> seconds.</p>
                                    <p>When a client makes too many queries in too short time, it
                                    gets rate-limited. Rate-limited queries are answered with a
                                    <code>REFUSED</code> reply and not further processed by FTL
                                    and prevent Pi-holes getting overwhelmed by rogue clients.
                                    It is important to note that rate-limiting is happening on a
                                    per-client basis. Other clients can continue to use FTL while
                                    rate-limited clients are short-circuited at the same time.</p>
                                <p>Rate-limiting may be disabled altogether by setting both
                                    values to zero.</p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <div class="col-lg-6 settings-level-expert d-none">
                <div class="card card-warning card-outline">
                    <div class="card-header">
                        <h1 class="card-title" data-configkeys="dns.listeningMode">Interface settings</h1>
                    </div>
                    <div class="card-body">
                        <div class="row">
                            <div class="col-lg-12">
                                <div class="mb-3">
                                    <div class="callout border-success mb-4">
                                        <h4>Recommended setting</h4>
                                        <div class="form-check">
                                            <input class="form-check-input" type="radio" name="DNSinterface" id="dns.listeningMode-LOCAL" data-key="dns.listeningMode" value="local">
                                            <label class="form-check-label" for="dns.listeningMode-LOCAL"><strong>Allow only local requests</strong></label>
                                            <p class="help-block">Allows only queries from devices that are on a subnet directly connected to this Pi-hole (local devices).</p>
                                        </div>
                                    </div>
                                    <div class="callout border-danger mb-4">
                                        <h4>Potentially dangerous options</h4>Make sure your Pi-hole is properly firewalled!
                                        <div class="form-check">
                                            <input class="form-check-input" type="radio" name="DNSinterface" id="dns.listeningMode-SINGLE" data-key="dns.listeningMode" value="single">
                                            <label class="form-check-label" for="dns.listeningMode-SINGLE"><strong>Respond only on interface <code id="interface-name-1"></code></strong></label>
                                        </div>
                                        <div class="form-check">
                                            <input class="form-check-input" type="radio" name="DNSinterface" id="dns.listeningMode-BIND" data-key="dns.listeningMode" value="bind">
                                            <label class="form-check-label" for="dns.listeningMode-BIND"><strong>Bind only to interface <code id="interface-name-2"></code></strong></label>
                                        </div>
                                        <div class="form-check">
                                            <input class="form-check-input" type="radio" name="DNSinterface" id="dns.listeningMode-ALL" data-key="dns.listeningMode" value="all">
                                            <label class="form-check-label" for="dns.listeningMode-ALL"><strong>Permit all origins</strong></label>
                                        </div>
                                        <p class="help-block">These options are dangerous on devices
                                            directly connected to the Internet such as cloud instances and are only safe if your
                                            Pi-hole is properly firewalled. In a typical at-home setup where your Pi-hole is
                                            located within your local network (and you have <strong>not</strong> forwarded port 53
                                            in your router!) they are safe to use.</p>
                                    </div>
                                </div>
                                <p>See <a href="https://docs.pi-hole.net/ftldns/interfaces/" rel="noopener noreferrer" target="_blank">our documentation</a> for further technical details.</p>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="card card-warning card-outline">
                    <div class="card-header">
                        <h3 class="card-title" data-configkeys="dns.domainNeeded dns.bogusPriv dns.dnssec">Advanced DNS settings</h3>
                    </div>
                    <div class="card-body">
                        <div class="row">
                            <div class="col-lg-12">
                                <div class="form-check">
                                    <input class="form-check-input" type="checkbox" id="dns.domainNeeded" data-key="dns.domainNeeded" title="domain-needed">
                                    <label class="form-check-label" for="dns.domainNeeded"><strong>Never forward non-FQDN queries</strong></label>
                                    <p class="help-block">Tells Pi-hole to never forward queries for plain
                                        names, without dots or domain parts, to upstream nameservers. If
                                        the name is not known from <code>/etc/hosts</code> or DHCP then a "not found"
                                        answer is returned.<br>
                                        If Conditional Forwarding is enabled, unticking this box may cause a partial
                                        DNS loop under certain circumstances (e.g. if a client would send TLD DNSSEC queries).</p>
                                </div>
                                <br>
                                <div class="form-check">
                                    <input class="form-check-input" type="checkbox" id="dns.bogusPriv" data-key="dns.bogusPriv" title="bogus-priv">
                                    <label class="form-check-label" for="dns.bogusPriv"><strong>Never forward reverse lookups for private IP ranges</strong></label>
                                    <p class="help-block">All reverse lookups for private IP ranges (i.e., <code>192.168.0.x/24</code>, etc.)
                                        which are not found in <code>/etc/hosts</code> or the DHCP leases are answered
                                        with "no such domain" rather than being forwarded upstream. The set
                                        of prefixes affected is the list given in <a href="https://tools.ietf.org/html/rfc6303" rel="noopener noreferrer" target="_blank">RFC6303</a>.</p>
                                        <p><strong>Important:</strong><br>Enabling these two options may increase your privacy,
                                        but may also prevent you from being able to access local hostnames if the Pi-hole is not used as DHCP server.
                                        Make sure you have set up conditional forwarding in this case.</p>
                                </div>
                                <br>
                                <div class="form-check">
                                    <input class="form-check-input" type="checkbox" id="dns.dnssec" data-key="dns.dnssec">
                                    <label class="form-check-label" for="dns.dnssec"><strong>Use DNSSEC</strong></label>
                                    <p class="help-block">Validate DNS replies and cache DNSSEC data. When forwarding DNS
                                        queries, Pi-hole requests the DNSSEC records needed to validate
                                        the replies. If a domain fails validation or the upstream does not
                                        support DNSSEC, this setting can cause issues resolving domains.
                                        Use an upstream DNS server which supports DNSSEC when activating DNSSEC. Note that
                                        the size of your log might increase significantly
                                        when enabling DNSSEC. A DNSSEC resolver test can be found
                                        <a href="https://dnssec.vs.uni-due.de/" rel="noopener noreferrer" target="_blank">here</a>.</p>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <div class="col-lg-12">
                <div class="card card-warning card-outline settings-level-expert d-none">
                    <div class="card-header">
                        <h3 class="card-title" data-configkeys="dns.revServers">Conditional forwarding</h3>
                    </div>
                    <div class="card-body">
                        <div class="row">
                            <div class="col-lg-12">
                                <p>If not configured as your DHCP server, Pi-hole typically won't be able to
                                    determine the names of devices on your local network.  As a
                                    result, tables such as Top Clients will only show IP addresses.</p>
                                <p>One solution for this is to configure Pi-hole to forward these
                                    requests to your DHCP server (most likely your router), but only for devices on your
                                    home network.  To configure this we will need to know the IP
                                    address of your DHCP server and which addresses belong to your local network.
                                    Exemplary input is given below as placeholder in the text boxes (if empty).</p>
                                <p>Enabling Conditional Forwarding will also forward all hostnames (i.e., non-FQDNs) to the router
                                    when "Never forward non-FQDNs" is <em>not</em> enabled.</p>
                                <p>The following list contains all reverse servers you want to add.</p>
                                <!-- The table saves its own changes independently of Save & Apply. -->
                                <textarea class="form-control field-sizing-content revServers" id="dns.revServers" placeholder="Enter reverse DNS servers, one per line"></textarea>

                                <table id="revServers-table" class="table table-striped table-bordered" width="100%">
                                    <thead>
                                        <tr>
                                            <th>Enabled</th>
                                            <th>Network Range <sup>1</sup></th>
                                            <th>Server IP <sup>2</sup></th>
                                            <th>Domain <sup>3</sup></th>
                                            <th></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        <!-- Dynamically updated -->
                                    </tbody>
                                    <tfoot class="add-new-item">
                                        <tr>
                                            <th id="enabled-revServers" class="revserver-chkbox" type="checkbox">
                                                <input type="checkbox" class="no-icheck">
                                            </th>
                                            <th id="network-revServers" class="revserver-network" contenteditable="true"></th>
                                            <th id="ip-revServers" class="revserver-ip" contenteditable="true"></th>
                                            <th id="domain-revServers" class="revserver-domain" contenteditable="true"></th>
                                            <th>
                                                <button type="button" id="btnAddRevServers" class="btn btn-primary btn-xs saveRevServers" title="Save the new entry"><i class="fa fa-plus"></i></button>
                                            </th>
                                        </tr>
                                        <tr>
                                            <th colspan="5">
                                                <ol>
                                                    <li>
                                                        <label>Local network range using <a href="https://en.wikipedia.org/wiki/Classless_Inter-Domain_Routing" target="_blank">CIDR notation</a></label>
                                                        <span class="help-block">If your local network spans 192.168.0.1 - 192.168.0.255, then you will have to input
                                                        <code>192.168.0.0/24</code>. If your local network is 192.168.47.1 - 192.168.47.255, it will be
                                                        <code>192.168.47.0/24</code> and similar. If your network is larger, the CIDR has to be  different,
                                                        for instance a range of 10.8.0.1 - 10.8.255.255 results in <code>10.8.0.0/16</code>, whereas an even
                                                        wider network of 10.0.0.1 - 10.255.255.255 results in <code>10.0.0.0/8</code>. Setting up IPv6 ranges
                                                        is exactly similar to setting up IPv4 here and fully supported. Feel free to reach out to us on our
                                                        <a href="https://discourse.pi-hole.net" rel="noopener noreferrer" target="_blank">Discourse forum</a>
                                                        in case you need any assistance setting up local host name resolution for your particular system.</span>
                                                    </li>
                                                    <li>
                                                        <label>IP address of your DHCP server (or router)</label>
                                                        <span class="help-block"></span>
                                                    </li>
                                                    <li>
                                                        <label>Local domain name (optional)</label>
                                                        <span class="help-block">You can also specify a local domain name (like <code>fritz.box</code>) to ensure queries to
                                                        devices ending in your local domain name will not leave your network, however, this is optional.
                                                        The local domain name must match the domain name specified in your DHCP server for this to work.
                                                        You can likely find it within the DHCP settings.</span>
                                                    </li>
                                                </ol>
                                            </th>
                                        </tr>
                                    </tfoot>
                                </table>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <div class="col-lg-12 save-button-container">
                <button type="button" class="btn btn-primary save-button"><i class="fa-solid fa-fw fa-floppy-disk"></i>&nbsp;Save & Apply</button>
            </div>
        </div>
    </div><!-- /.container-fluid -->
</div><!-- /.app-content -->

<script src="<?=pihole.fileversion('vendor/bootstrap5-toggle/bootstrap5-toggle.jquery.min.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/settings-dns.js')?>"></script>
<script src="<?=pihole.fileversion('scripts/js/settings.js')?>"></script>

<? mg.include('scripts/lua/footer.lp','r')?>
