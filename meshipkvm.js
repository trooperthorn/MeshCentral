/**
* @description MeshCentral IP KVM Management Module
* @author Ylian Saint-Hilaire
* @copyright Intel Corporation 2021-2022
* @license Apache-2.0
* @version v0.0.1
*/

function CreateIPKVMManager(parent) {
    const obj = {};
    obj.parent = parent;
    obj.managedGroups = {} // meshid --> Manager
    obj.managedPorts = {} // nodeid --> PortInfo

    // Mesh Rights
    const MESHRIGHT_EDITMESH = 0x00000001; // 1
    const MESHRIGHT_MANAGEUSERS = 0x00000002; // 2
    const MESHRIGHT_MANAGECOMPUTERS = 0x00000004; // 4
    const MESHRIGHT_REMOTECONTROL = 0x00000008; // 8
    const MESHRIGHT_AGENTCONSOLE = 0x00000010; // 16
    const MESHRIGHT_SERVERFILES = 0x00000020; // 32
    const MESHRIGHT_WAKEDEVICE = 0x00000040; // 64
    const MESHRIGHT_SETNOTES = 0x00000080; // 128
    const MESHRIGHT_REMOTEVIEWONLY = 0x00000100; // 256
    const MESHRIGHT_NOTERMINAL = 0x00000200; // 512
    const MESHRIGHT_NOFILES = 0x00000400; // 1024
    const MESHRIGHT_NOAMT = 0x00000800; // 2048
    const MESHRIGHT_DESKLIMITEDINPUT = 0x00001000; // 4096
    const MESHRIGHT_LIMITEVENTS = 0x00002000; // 8192
    const MESHRIGHT_CHATNOTIFY = 0x00004000; // 16384
    const MESHRIGHT_UNINSTALL = 0x00008000; // 32768
    const MESHRIGHT_NODESKTOP = 0x00010000; // 65536
    const MESHRIGHT_REMOTECOMMAND = 0x00020000; // 131072
    const MESHRIGHT_RESETOFF = 0x00040000; // 262144
    const MESHRIGHT_GUESTSHARING = 0x00080000; // 524288
    const MESHRIGHT_DEVICEDETAILS = 0x00100000; // ?1048576?
    const MESHRIGHT_NOREGISTRY = 0x00400000; // 4194304
    const MESHRIGHT_ADMIN = 0xFFFFFFFF;

    // Subscribe for mesh creation events
    parent.AddEventDispatch(['server-createmesh', 'server-deletemesh', 'server-editmesh', 'devport-operation'], obj);
    obj.HandleEvent = function (source, event, ids, id) {
        if ((event == null) || (event.mtype != 4)) return;
        if (event.action == 'createmesh') {
            // Start managing this new device group
            startManagement(parent.webserver.meshes[event.meshid]);
        } else if (event.action == 'deletemesh') {
            // Stop managing this device group
            stopManagement(event.meshid);
        } else if ((event.action == 'meshchange') && (event.relayid != null)) {
            // See if the relayid changed
            changeManagementRelayId(event.meshid, event.relayid);
        } else if ((event.action == 'turnon') || (event.action == 'turnoff')) {
            // Perform power operation
            const manager = obj.managedGroups[event.meshid];
            if ((manager) && (manager.powerOperation)) { manager.powerOperation(event); }
        }
    }

    // Run thru the list of device groups that require 
    for (var i in parent.webserver.meshes) {
        const mesh = parent.webserver.meshes[i];
        if ((mesh.mtype == 4) && (mesh.deleted == null)) { startManagement(mesh); }
    }

    // Start managing a IP KVM device
    function startManagement(mesh) {
        if ((mesh == null) || (mesh.mtype != 4) || (mesh.kvm == null) || (mesh.deleted != null) || (obj.managedGroups[mesh._id] != null)) return;
        var port = 443, hostSplit = mesh.kvm.host.split(':'), host = hostSplit[0];
        if (hostSplit.length == 2) { port = parseInt(hostSplit[1]); }
        if (mesh.kvm.model == 1) { // Raritan KX III
            const manager = CreateRaritanKX3Manager(obj, host, port, mesh.kvm.user, mesh.kvm.pass);
            manager.meshid = mesh._id;
            manager.relayid = mesh.relayid;
            manager.domainid = mesh._id.split('/')[1];
            obj.managedGroups[mesh._id] = manager;
            manager.onStateChanged = onStateChanged;
            manager.onPortsChanged = onPortsChanged;
            manager.start();
        } else if (mesh.kvm.model == 2) { // WebPowerSwitch 7
            const manager = CreateWebPowerSwitch(obj, host, port, mesh.kvm.user, mesh.kvm.pass);
            manager.meshid = mesh._id;
            manager.relayid = mesh.relayid;
            manager.domainid = mesh._id.split('/')[1];
            obj.managedGroups[mesh._id] = manager;
            manager.onStateChanged = onStateChanged;
            manager.onPortsChanged = onPortsChanged;
            manager.start();
        } else if (mesh.kvm.model == 3) { // PiKVM
            const manager = CreatePiKvmManager(obj, host, port, mesh.kvm.user, mesh.kvm.pass);
            manager.meshid = mesh._id;
            manager.relayid = mesh.relayid;
            manager.domainid = mesh._id.split('/')[1];
            obj.managedGroups[mesh._id] = manager;
            manager.onStateChanged = onStateChanged;
            manager.onPortsChanged = onPortsChanged;
            manager.start();
        }
    }

    // Stop managing a IP KVM device
    function stopManagement(meshid) {
        const manager = obj.managedGroups[meshid];
        if (manager != null) {
            // Remove all managed ports
            for (var i = 0; i < manager.ports.length; i++) {
                const port = manager.ports[i];
                const nodeid = generateIpKvmNodeId(manager.meshid, port.PortId, manager.domainid);
                delete obj.managedPorts[nodeid]; // Remove the managed port
            }

            // Remove the manager
            delete obj.managedGroups[meshid];
            manager.stop();
        }
    }

    // Change the relayid of a managed device if needed
    function changeManagementRelayId(meshid, relayid) {
        const manager = obj.managedGroups[meshid];
        if ((manager != null) && (manager.relayid != null) && (manager.relayid != relayid)) { manager.updateRelayId(relayid); }
    }

    // Called when a KVM device changes state
    function onStateChanged(sender, state) {
        /*
        console.log('State: ' + ['Disconnected', 'Connecting', 'Connected'][state]);
        if (state == 2) {
            if (sender.deviceModel) { console.log('DeviceModel:', sender.deviceModel); }
            if (sender.firmwareVersion) { console.log('FirmwareVersion:', sender.firmwareVersion); }
        }
        */

        if (state == 0) {
            // Disconnect all nodes for this device group
            for (var i in sender.ports) {
                const port = sender.ports[i];
                const nodeid = generateIpKvmNodeId(sender.meshid, port.PortId, sender.domainid);
                if (obj.managedPorts[nodeid] != null) {
                    parent.ClearConnectivityState(sender.meshid, nodeid, 1, null, null);
                    delete obj.managedPorts[nodeid];
                }
            }
        }

    }

    // Called when a KVM device changes state
    function onPortsChanged(sender, updatedPorts) {
        for (var i = 0; i < updatedPorts.length; i++) {
            const port = sender.ports[updatedPorts[i]];
            const nodeid = generateIpKvmNodeId(sender.meshid, port.PortId, sender.domainid);
            if ((port.Status == 1) && (port.Class == 'PDU')) {
                //console.log(port.PortNumber + ', ' + port.PortId + ', ' + port.Name + ', ' + port.State);
                if ((obj.managedPorts[nodeid] == null) || (obj.managedPorts[nodeid].name != port.Name)) {
                    parent.db.Get(nodeid, function (err, nodes) {
                        if ((err != null) || (nodes == null)) return;
                        const mesh = parent.webserver.meshes[sender.meshid];
                        if (mesh == null) return; // The device group was removed while the database lookup was pending
                        if (nodes.length == 0) {
                            // The device does not exist, create it
                            const device = { type: 'node', mtype: 4, _id: nodeid, icon: 4, meshid: sender.meshid, name: port.Name, rname: port.Name, domain: sender.domainid, portid: port.PortId, portnum: port.PortNumber, porttype: 'PDU' };
                            parent.db.Set(device);

                            // Event the new node
                            parent.DispatchEvent(parent.webserver.CreateMeshDispatchTargets(sender.meshid, [nodeid]), obj, { etype: 'node', action: 'addnode', nodeid: nodeid, node: device, msgid: 57, msgArgs: [port.Name, mesh.name], msg: ('Added device ' + port.Name + ' to device group ' + mesh.name), domain: sender.domainid });
                        } else {
                            // The device exists, update it
                            var changed = false;
                            const device = nodes[0];
                            if (device.rname != port.Name) { device.rname = port.Name; changed = true; } // Update the device port name
                            if ((mesh.flags) && (mesh.flags & 2) && (device.name != port.Name)) { device.name = port.Name; changed = true; } // Sync device name to port name
                            if (changed) {
                                // Update the database and event the node change
                                parent.db.Set(device);
                                parent.DispatchEvent(parent.webserver.CreateMeshDispatchTargets(sender.meshid, [nodeid]), obj, { etype: 'node', action: 'changenode', nodeid: nodeid, node: device, domain: sender.domainid, nolog: 1 });
                            }
                        }

                        // Set the connectivity state if needed
                        if (obj.managedPorts[nodeid] == null) {
                            parent.SetConnectivityState(sender.meshid, nodeid, Date.now(), 1, port.State ? 1 : 8, null, null);
                            obj.managedPorts[nodeid] = { name: port.Name, meshid: sender.meshid, portid: port.PortId, portType: port.PortType, portNo: port.PortIndex };
                        }
                    });
                } else {
                    // Update connectivity state
                    parent.SetConnectivityState(sender.meshid, nodeid, Date.now(), 1, port.State ? 1 : 8, null, null);
                }
            } else if ((port.Status == 1) && (port.Class == 'KVM')) {
                //console.log(port.PortNumber + ', ' + port.PortId + ', ' + port.Name + ', ' + port.Type + ', ' + ((port.StatAvailable == 0) ? 'Idle' : 'Connected'));
                if ((obj.managedPorts[nodeid] == null) || (obj.managedPorts[nodeid].name != port.Name)) {
                    parent.db.Get(nodeid, function (err, nodes) {
                        if ((err != null) || (nodes == null)) return;
                        const mesh = parent.webserver.meshes[sender.meshid];
                        if (mesh == null) return; // The device group was removed while the database lookup was pending
                        if (nodes.length == 0) {
                            // The device does not exist, create it
                            const device = { type: 'node', mtype: 4, _id: nodeid, icon: 1, meshid: sender.meshid, name: port.Name, rname: port.Name, domain: sender.domainid, porttype: port.Type, portid: port.PortId, portnum: port.PortNumber };
                            parent.db.Set(device);

                            // Event the new node
                            parent.DispatchEvent(parent.webserver.CreateMeshDispatchTargets(sender.meshid, [nodeid]), obj, { etype: 'node', action: 'addnode', nodeid: nodeid, node: device, msgid: 57, msgArgs: [port.Name, mesh.name], msg: ('Added device ' + port.Name + ' to device group ' + mesh.name), domain: sender.domainid });
                        } else {
                            // The device exists, update it
                            var changed = false;
                            const device = nodes[0];
                            if (device.rname != port.Name) { device.rname = port.Name; changed = true; } // Update the device port name
                            if ((mesh.flags) && (mesh.flags & 2) && (device.name != port.Name)) { device.name = port.Name; changed = true; } // Sync device name to port name
                            if (changed) {
                                // Update the database and event the node change
                                parent.db.Set(device);
                                parent.DispatchEvent(parent.webserver.CreateMeshDispatchTargets(sender.meshid, [nodeid]), obj, { etype: 'node', action: 'changenode', nodeid: nodeid, node: device, domain: sender.domainid, nolog: 1 });
                            }
                        }

                        // Set the connectivity state if needed
                        if (obj.managedPorts[nodeid] == null) {
                            parent.SetConnectivityState(sender.meshid, nodeid, Date.now(), 1, (port.Power === false) ? 8 : ((port.Power === null) ? 7 : 1), null, null);
                            obj.managedPorts[nodeid] = { name: port.Name, meshid: sender.meshid, portid: port.PortId, portType: port.PortType, portNo: port.PortIndex };
                        } else if (port.Power !== undefined) {
                            parent.SetConnectivityState(sender.meshid, nodeid, Date.now(), 1, (port.Power === false) ? 8 : ((port.Power === null) ? 7 : 1), null, null); // This port reports its power state: on, off, or null when it cannot tell (7 = present)
                        }

                        // Update busy state
                        const portInfo = obj.managedPorts[nodeid];
                        if ((portInfo.sessions != null) != (port.StatAvailable != 0)) {
                            if (port.StatAvailable != 0) { portInfo.sessions = { kvm: { 'busy': 1 } } } else { delete portInfo.sessions; }

                            // Event the new sessions, this will notify everyone that agent sessions have changed
                            var event = { etype: 'node', action: 'devicesessions', nodeid: nodeid, domain: sender.domainid, sessions: portInfo.sessions, nolog: 1 };
                            parent.DispatchEvent(parent.webserver.CreateMeshDispatchTargets(sender.meshid, [nodeid]), obj, event);
                        }
                    });
                } else {
                    // Update the power state if this port reports it
                    if (port.Power !== undefined) { parent.SetConnectivityState(sender.meshid, nodeid, Date.now(), 1, (port.Power === false) ? 8 : ((port.Power === null) ? 7 : 1), null, null); }

                    // Update busy state
                    const portInfo = obj.managedPorts[nodeid];
                    if ((portInfo.sessions != null) != (port.StatAvailable != 0)) {
                        if (port.StatAvailable != 0) { portInfo.sessions = { kvm: { 'busy': 1 } } } else { delete portInfo.sessions; }

                        // Event the new sessions, this will notify everyone that agent sessions have changed
                        var event = { etype: 'node', action: 'devicesessions', nodeid: nodeid, domain: sender.domainid, sessions: portInfo.sessions, nolog: 1 };
                        parent.DispatchEvent(parent.webserver.CreateMeshDispatchTargets(sender.meshid, [nodeid]), obj, event);
                    }
                }
            } else {
                if (obj.managedPorts[nodeid] != null) {
                    // This port is no longer connected
                    parent.ClearConnectivityState(sender.meshid, nodeid, 1, null, null);
                    const mesh = parent.webserver.meshes[sender.meshid];

                    // If the device group policy is set to auto-remove devices, remove it now
                    if ((mesh != null) && (mesh.flags) && (mesh.flags & 1)) {                       // Auto-remove devices
                        parent.db.Remove(nodeid);                                 // Remove node with that id
                        parent.db.Remove('nt' + nodeid);                          // Remove notes
                        parent.db.Remove('lc' + nodeid);                          // Remove last connect time
                        parent.db.Remove('al' + nodeid);                          // Remove error log last time
                        parent.db.RemoveAllNodeEvents(sender.domainid, nodeid);   // Remove all events for this node
                        parent.db.removeAllPowerEventsForNode(nodeid);            // Remove all power events for this node

                        // Event node deletion
                        parent.DispatchEvent(parent.webserver.CreateMeshDispatchTargets(sender.meshid, [nodeid]), obj, { etype: 'node', action: 'removenode', nodeid: nodeid, domain: sender.domainid, nolog: 1 });
                    }

                    // Remove the managed port
                    delete obj.managedPorts[nodeid];
                }
            }
        }
    }

    // Generate the nodeid from the device group and device identifier
    function generateIpKvmNodeId(meshid, portid, domainid) {
        return 'node/' + domainid + '/' + parent.crypto.createHash('sha384').update(Buffer.from(meshid + '/' + portid)).digest().toString('base64').replace(/\+/g, '@').replace(/\//g, '$');
    }

    // Parse an incoming HTTP request URL
    // Format: <prefix>/ipkvm.ashx/<64 char nid>[/~t<access token>]/<device path>
    function parseIpKvmUrl(domain, url) {
        const q = new URL(url, 'http://localhost');
        const i = q.pathname.indexOf('/ipkvm.ashx/');
        if (i == -1) return null;
        const urlargs = q.pathname.substring(i + 12).split('/');
        if (urlargs[0].length != 64) return null;
        const nodeid = 'node/' + domain.id + '/' + urlargs[0];
        const nid = urlargs[0];
        const kvmport = obj.managedPorts[nodeid];
        if (kvmport == null) return null;
        const kvmmanager = obj.managedGroups[kvmport.meshid];
        if (kvmmanager == null) return null;
        urlargs.shift();
        var token = null;
        if ((urlargs.length > 0) && urlargs[0].startsWith(IPKVM_TOKEN_PREFIX)) { token = urlargs.shift().substring(IPKVM_TOKEN_PREFIX.length); }
        var relurl = '/' + urlargs.join('/');
        if (relurl.endsWith('/.websocket')) { relurl = relurl.substring(0, relurl.length - 11); }
        const basepath = q.pathname.substring(0, i + 76); // <prefix>/ipkvm.ashx/<nid>
        return { domain: domain.id, relurl: relurl, basepath: basepath, preurl: basepath, search: q.search, urltoken: token, nodeid: nodeid, nid: nid, kvmmanager: kvmmanager, kvmport: kvmport };
    }

    // Device content is served with a CSP "sandbox" so it runs in an opaque origin, separate from the
    // MeshCentral page (no same-origin requests, Origin: null is refused by control.ashx). Sandboxed
    // pages do not send the SameSite session cookie on sub-requests, so their URLs carry an access token
    // bound to the user, the KVM port and the web session instead.
    const IPKVM_TOKEN_PREFIX = '~t';
    const IPKVM_TOKEN_MINUTES = 480;
    function makeIpKvmToken(req, nodeid) {
        return parent.encodeCookie({ a: 'ipkvm', kvmu: req.session.userid, kvmn: nodeid, kvmx: req.session.x }, parent.loginCookieEncryptionKey);
    }

    // Find the user for this request, from the web session or from the URL access token. Returns null if not authorized.
    function getIpKvmUser(req, reqinfo) {
        var userid = null;
        if ((req.session != null) && (typeof req.session.userid == 'string')) {
            userid = req.session.userid;
            reqinfo.sessionauth = true;
        } else if (reqinfo.urltoken != null) {
            const t = parent.decodeCookie(reqinfo.urltoken, parent.loginCookieEncryptionKey, IPKVM_TOKEN_MINUTES);
            if ((t == null) || (t.a !== 'ipkvm') || (t.kvmn !== reqinfo.nodeid) || (typeof t.kvmu != 'string')) return null;
            if ((t.kvmx != null) && (parent.webserver.destroyedSessions != null) && (parent.webserver.destroyedSessions[t.kvmu + '/' + t.kvmx] != null)) return null; // The web session logged out
            userid = t.kvmu;
        }
        if (userid == null) return null;
        const user = parent.webserver.users[userid];
        if (user == null) return null;
        const rights = parent.webserver.GetNodeRights(user, reqinfo.kvmmanager.meshid, reqinfo.nodeid);
        if ((rights & MESHRIGHT_REMOTECONTROL) == 0) return null;
        reqinfo.rights = rights;
        return user;
    }

    // Handle a IP-KVM HTTP get request
    obj.handleIpKvmGet = function (domain, req, res, next) {
        // Parse the URL and get information about this KVM port
        const reqinfo = parseIpKvmUrl(domain, req.url);
        if (reqinfo == null) { next(); return; }

        // Check node rights
        const user = getIpKvmUser(req, reqinfo);
        if (user == null) { next(); return; }

        // A logged in browser always works from a URL that carries a fresh access token, so the sandboxed page
        // and everything it loads (scripts, images, the KVM websocket) keep working without cookies.
        if (reqinfo.sessionauth === true) {
            const token = makeIpKvmToken(req, reqinfo.nodeid);
            if (token == null) { next(); return; }
            if (reqinfo.urltoken == null) {
                res.redirect(reqinfo.basepath + '/' + IPKVM_TOKEN_PREFIX + token + ((reqinfo.relurl == '/') ? (reqinfo.kvmmanager.landingPath || '/jsclient/Client.asp') : reqinfo.relurl) + reqinfo.search);
                return;
            }
            reqinfo.urltoken = token;
        }
        reqinfo.preurl = reqinfo.basepath + '/' + IPKVM_TOKEN_PREFIX + reqinfo.urltoken;

        // Process the request
        reqinfo.kvmmanager.handleIpKvmGet(domain, reqinfo, req, res, next);
    }

    // Handle a IP-KVM HTTP websocket request
    obj.handleIpKvmWebSocket = function (domain, ws, req) {
        // Parse the URL and get information about this KVM port
        const reqinfo = parseIpKvmUrl(domain, req.url);
        if (reqinfo == null) { try { ws.close(); } catch (ex) { } return; }

        // Check node rights, from the web session or the URL access token
        const user = getIpKvmUser(req, reqinfo);
        if (user == null) { try { ws.close(); } catch (ex) { } return; }

        // Add more logging data to the request information
        reqinfo.clientIp = req.clientIp;
        reqinfo.userid = user._id;
        reqinfo.username = user.name;

        // Process the request
        reqinfo.kvmmanager.handleIpKvmWebSocket(domain, reqinfo, ws, req);
    }

    return obj;
}



// Create Raritan Dominion KX III Manager
// CSP for content proxied from a KVM device. "sandbox" without allow-same-origin gives the page an opaque origin:
// it cannot read MeshCentral responses, its requests carry no SameSite session cookie and control.ashx refuses
// its "Origin: null" websocket. Inside that sandbox the device client may use inline script.
const IPKVM_DEVICE_CSP = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads; default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'";

// In an opaque origin, touching sessionStorage, localStorage or document.cookie throws. Give the device client in-memory stand-ins.
const IPKVM_STORAGE_SHIM = "(function(){function m(){var d={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){var k=Object.keys(d);return(i<k.length)?k[i]:null},get length(){return Object.keys(d).length}}}['sessionStorage','localStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(e2){}}});try{document.cookie}catch(e){try{Object.defineProperty(document,'cookie',{get:function(){return''},set:function(){},configurable:true})}catch(e2){}}})();";

function CreateRaritanKX3Manager(parent, hostname, port, username, password) {
    const https = require('https');
    const obj = {};
    var updateTimer = null;
    var retryTimer = null;

    obj.authCookie = null;
    obj.state = 0; // 0 = Disconnected, 1 = Connecting, 2 = Connected
    obj.ports = [];
    obj.portCount = 0;
    obj.portHash = null;
    obj.deviceCount = 0;
    obj.deviceHash = null;
    obj.started = false;

    // Events
    obj.onStateChanged = null;
    obj.onPortsChanged = null;

    function onCheckServerIdentity(cert) {
        console.log('TODO: Certificate Check');
    }

    obj.start = function () {
        if (obj.started) return;
        obj.started = true;
        if (obj.relayid) {
            obj.router = CreateMiniRouter(parent, obj.relayid, hostname, port);
            obj.router.start(function () { connect(); });
        } else {
            connect();
        }
    }

    obj.stop = function () {
        if (!obj.started) return;
        obj.started = false;
        if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
        setState(0);
        if (obj.router) { obj.router.stop(); delete obj.router; }
    }

    // If the relay device has changed, update our router
    obj.updateRelayId = function (relayid) {
        obj.relayid = relayid;
        if (obj.router != null) { obj.router.nodeid = relayid; }
    }

    function setState(newState) {
        if (obj.state == newState) return;
        obj.state = newState;
        if (obj.onStateChanged != null) { obj.onStateChanged(obj, newState); }
        if ((newState == 2) && (updateTimer == null)) { updateTimer = setInterval(obj.update, 10000); }
        if ((newState != 2) && (updateTimer != null)) { clearInterval(updateTimer); updateTimer = null; }
        if ((newState == 0) && (obj.started == true) && (retryTimer == null)) { retryTimer = setTimeout(connect, 20000); }
        if (newState == 0) { obj.ports = []; obj.portCount = 0; obj.deviceCount = 0; }
    }

    function connect() {
        if (obj.state != 0) return;
        setState(1); // 1 = Connecting
        obj.authCookie = null;
        if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
        const data = Buffer.from('is_dotnet=0&is_javafree=0&is_standalone_client=0&is_javascript_kvm_client=1&is_javascript_rsc_client=1&login=' + encodeURIComponent(username) + '&password=' + encodeURIComponent(password) + '&action_login=Login');
        const options = {
            hostname: hostname,
            port: port,
            rejectUnauthorized: false,
            checkServerIdentity: onCheckServerIdentity,
            path: '/auth.asp?client=javascript', // ?client=standalone
            method: 'POST',
            headers: {
                'Content-Type': 'text/html; charset=UTF-8',
                'Content-Length': data.length
            }
        }
        const req = https.request(options, function (res) {
            if (obj.state == 0) return;
            if ((res.statusCode != 302) || (res.headers['set-cookie'] == null) || (res.headers['location'] == null)) { setState(0); return; }
            for (var i in res.headers['set-cookie']) { if (res.headers['set-cookie'][i].startsWith('pp_session_id=')) { obj.authCookie = res.headers['set-cookie'][i].substring(14).split(';')[0]; } }
            if (obj.authCookie == null) { setState(0); return; }
            res.on('data', function (d) { })
            fetchInitialInformation();
        })
        req.on('error', function (error) { setState(0); });
        req.on('timeout', function () { setState(0); });
        req.write(data);
        req.end();
    }

    function checkCookie() {
        if (obj.state != 2) return;
        const options = {
            hostname: hostname,
            port: port,
            rejectUnauthorized: false,
            checkServerIdentity: onCheckServerIdentity,
            path: '/cookiecheck.asp',
            method: 'GET',
            headers: {
                'Content-Type': 'text/html; charset=UTF-8',
                'Cookie': 'pp_session_id=' + obj.authCookie
            }
        }
        const req = https.request(options, function (res) {
            if (obj.state == 0) return;
            if (res.statusCode != 302) { setState(0); return; }
            if (res.headers['set-cookie'] != null) { for (var i in res.headers['set-cookie']) { if (res.headers['set-cookie'][i].startsWith('pp_session_id=')) { obj.authCookie = res.headers['set-cookie'][i].substring(14).split(';')[0]; } } }
            res.on('data', function (d) { })
        });
        req.on('error', function (error) { setState(0); });
        req.on('timeout', function () { setState(0); });
        req.end();
    }

    function fetchInitialInformation() {
        obj.fetch('/webs_cron.asp?_portsstatushash=&_devicesstatushash=&webs_job=sidebarupdates', null, null, function (server, tag, data) {
            try {
                data = data.toString();
                const parsed = parseJsScript(data);
                for (var i in parsed['updateSidebarPanel']) {
                    if (Array.isArray(parsed['updateSidebarPanel'][i]) && parsed['updateSidebarPanel'][i][0] == "cron_device") {
                        obj.firmwareVersion = getSubString(parsed['updateSidebarPanel'][i][1], "Firmware:  ", "<");
                        obj.deviceModel = getSubString(parsed['updateSidebarPanel'][i][1], "<div class=\"device-model\">", "<");
                    }
                }
            } catch (ex) { setState(0); return; }
            obj.fetch('/sidebar.asp', null, null, function (server, tag, data) {
                try {
                    data = data.toString();
                    var dataBlock = getSubString(data, "updateKVMLinkHintOnContainer();", "devices.resetDevicesNew(1);");
                    if (dataBlock == null) { setState(0); return; }
                    const parsed = parseJsScript(dataBlock);
                    if (!Array.isArray(parsed['updatePortStatus']) || !Array.isArray(parsed['updatePortStatus'][0])
                        || !Array.isArray(parsed['updateDeviceStatus']) || !Array.isArray(parsed['updateDeviceStatus'][0])
                        || !Array.isArray(parsed['addPortNew'])) { setState(0); return; }
                    obj.portCount = parseInt(parsed['updatePortStatus'][0][0]) - 2;
                    obj.portHash = parsed['updatePortStatus'][0][1];
                    obj.deviceCount = parseInt(parsed['updateDeviceStatus'][0][0]);
                    obj.deviceHash = parsed['updateDeviceStatus'][0][1];
                    var updatedPorts = [];
                    for (var i = 0; i < parsed['addPortNew'].length; i++) {
                        const portInfo = parsePortInfo(parsed['addPortNew'][i]);
                        obj.ports[portInfo.hIndex] = portInfo;
                        updatedPorts.push(portInfo.hIndex);
                    }
                    setState(2);
                    if (obj.onPortsChanged != null) { obj.onPortsChanged(obj, updatedPorts); }
                } catch (ex) { setState(0); return; }
            });
        });
    }

    obj.update = function () {
        obj.fetch('/webs_cron.asp?_portsstatushash=' + obj.portHash + '&_devicesstatushash=' + obj.deviceHash, null, null, function (server, tag, data) {
            try {
                data = data.toString();
                const parsed = parseJsScript(data);
                if (Array.isArray(parsed['updatePortStatus']) && Array.isArray(parsed['updatePortStatus'][0])) {
                    obj.portCount = parseInt(parsed['updatePortStatus'][0][0]) - 2;
                    obj.portHash = parsed['updatePortStatus'][0][1];
                }
                if (Array.isArray(parsed['updateDeviceStatus']) && Array.isArray(parsed['updateDeviceStatus'][0])) {
                    obj.deviceCount = parseInt(parsed['updateDeviceStatus'][0][0]);
                    obj.deviceHash = parsed['updateDeviceStatus'][0][1];
                }
                if (Array.isArray(parsed['updatePort'])) {
                    var updatedPorts = [];
                    for (var i = 0; i < parsed['updatePort'].length; i++) {
                        const portInfo = parsePortInfo(parsed['updatePort'][i]);
                        obj.ports[portInfo.hIndex] = portInfo;
                        updatedPorts.push(portInfo.hIndex);
                    }
                    if ((updatedPorts.length > 0) && (obj.onPortsChanged != null)) { obj.onPortsChanged(obj, updatedPorts); }
                }
            } catch (ex) { setState(0); return; }
        });
    }

    function parsePortInfo(args) {
        var out = {};
        if (!Array.isArray(args)) return out;
        for (var i = 0; i < args.length; i++) {
            var parsed = parseJsScript(args[i]);
            if (!parsed || !Array.isArray(parsed.J) || !Array.isArray(parsed.J[0])) continue;
            var v = parsed.J[0][1], vv = parseInt(v);
            out[parsed.J[0][0]] = (v == vv) ? vv : v;
        }
        return out;
    }

    function getSubString(str, start, end) {
        var i = str.indexOf(start);
        if (i < 0) return null;
        str = str.substring(i + start.length);
        i = str.indexOf(end);
        if (i >= 0) { str = str.substring(0, i); }
        return str;
    }

    // Parse JavaScript code calls
    function parseJsScript(str) {
        const out = {};
        var functionName = '';
        var args = [];
        var arg = null;
        var stack = [];
        for (var i = 0; i < str.length; i++) {
            if (stack.length == 0) {
                if (str[i] != '(') {
                    if (isAlphaNumeric(str[i])) { functionName += str[i]; } else { functionName = ''; }
                } else {
                    stack.push(')');
                }
            } else {
                if (str[i] == stack[stack.length - 1]) {
                    if (stack.length > 1) { if (arg == null) { arg = str[i]; } else { arg += str[i]; } }
                    if (stack.length == 2) {
                        if (arg != null) { args.push(trimQuotes(arg)); }
                        arg = null;
                    } else if (stack.length == 1) {
                        if (arg != null) { args.push(trimQuotes(arg)); arg = null; }
                        if (args.length > 0) {
                            if (out[functionName] == null) {
                                out[functionName] = [args];
                            } else {
                                out[functionName].push(args);
                            }
                        }
                        args = [];
                    }
                    stack.pop();
                } else if ((str[i] == '\'') || (str[i] == '"') || (str[i] == '(')) {
                    if (str[i] == '(') { stack.push(')'); } else { stack.push(str[i]); }
                    if (stack.length > 0) {
                        if (arg == null) { arg = str[i]; } else { arg += str[i]; }
                    }
                } else {
                    if ((stack.length == 1) && (str[i] == ',')) {
                        if (arg != null) { args.push(trimQuotes(arg)); arg = null; }
                    } else {
                        if (stack.length > 0) { if (arg == null) { arg = str[i]; } else { arg += str[i]; } }
                    }
                }
            }
        }
        return out;
    }

    function trimQuotes(str) {
        if ((str == null) || (str.length < 2)) return str;
        str = str.trim();
        if ((str[0] == '\'') && (str[str.length - 1] == '\'')) { return str.substring(1, str.length - 1); }
        if ((str[0] == '"') && (str[str.length - 1] == '"')) { return str.substring(1, str.length - 1); }
        return str;
    }

    function isAlphaNumeric(char) {
        return ((char >= 'A') && (char <= 'Z')) || ((char >= 'a') && (char <= 'z')) || ((char >= '0') && (char <= '9'));
    }

    obj.fetch = function (url, postdata, tag, func) {
        if (obj.state == 0) return;

        var data = [];
        const options = {
            hostname: obj.router ? 'localhost' : hostname,
            port: obj.router ? obj.router.tcpServerPort : port,
            rejectUnauthorized: false,
            checkServerIdentity: onCheckServerIdentity,
            path: url,
            method: (postdata != null) ? 'POST' : 'GET',
            headers: {
                'Content-Type': 'text/html; charset=UTF-8',
                'Cookie': 'pp_session_id=' + obj.authCookie
            }
        }
        const req = https.request(options, function (res) {
            if (obj.state == 0) return;
            if (res.statusCode != 200) { setState(0); return; }
            if (res.headers['set-cookie'] != null) { for (var i in res.headers['set-cookie']) { if (res.headers['set-cookie'][i].startsWith('pp_session_id=')) { obj.authCookie = res.headers['set-cookie'][i].substring(14).split(';')[0]; } } }
            res.on('data', function (d) { data.push(d); });
            res.on('end', function () {
                // This line is used for debugging only, used to swap a file.
                //if (url.endsWith('js_kvm_client.1604062083669.min.js')) { data = [ parent.parent.fs.readFileSync('c:\\tmp\\js_kvm_client.1604062083669.min.js') ] ; }
                func(obj, tag, Buffer.concat(data), res);
            });
        });
        req.on('error', function (error) { setState(0); });
        req.on('timeout', function () { setState(0); });
        req.end();
    }

    // Handle a IP-KVM HTTP get request
    obj.handleIpKvmGet = function (domain, reqinfo, req, res, next) {
        if (reqinfo.relurl == '/') { res.redirect(reqinfo.preurl + '/jsclient/Client.asp'); return; }

        // Example: /jsclient/Client.asp#portId=P_000d5d20f64c_1
        obj.fetch(reqinfo.relurl, null, [res, reqinfo], function (server, args, data, rres) {
            const resx = args[0], xreqinfo = args[1];
            const ctype = rres.headers['content-type'];
            if (ctype) { resx.set('content-type', ctype); }
            // This content comes from the KVM device, so run it in a sandboxed, opaque origin, separate from the MeshCentral page.
            resx.set('Content-Security-Policy', IPKVM_DEVICE_CSP);
            resx.set('X-Content-Type-Options', 'nosniff');
            resx.set('Referrer-Policy', 'no-referrer'); // The URL carries an access token
            if (xreqinfo.relurl.startsWith('/js/js_kvm_client.')) {
                data = data.toString();
                // Since our cookies can't be read from the html page for security, we embed a dummy cookie into the page.
                data = data.replace('module$js$helper$Extensions.Utils.getCookieValue("pp_session_id")', '"DUMMCOOKIEY"');
                // Add the connection information directly into the file. Device supplied values are serialised with
                // JSON.stringify so a port name or id with quotes still works.
                data = data.replace('\'use strict\';', '\'use strict\';' + IPKVM_STORAGE_SHIM + 'sessionStorage.setItem("portPermission","CCC");sessionStorage.setItem("appId","1638838693725_3965868704642470");sessionStorage.setItem("portId",' + JSON.stringify(String(xreqinfo.kvmport.portid)) + ');sessionStorage.setItem("channelName",' + JSON.stringify(String(xreqinfo.kvmport.name)) + ');sessionStorage.setItem("portType",' + JSON.stringify(String(xreqinfo.kvmport.portType)) + ');sessionStorage.setItem("portNo",' + JSON.stringify(String(xreqinfo.kvmport.portNo)) + ');');
                // Replace the WebSocket code in one of the files to make it work with our server (keeps the domain prefix and access token).
                data = data.replace('b=new WebSocket(e+"//"+c+"/"+g);', 'b=new WebSocket(e+"//"+c+' + JSON.stringify(xreqinfo.preurl + '/') + '+g);');
            } else if ((typeof ctype == 'string') && (ctype.toLowerCase().indexOf('text/html') >= 0)) {
                // Device pages may use web storage before js_kvm_client runs; storage is unavailable in a sandboxed origin.
                data = data.toString();
                const shim = '<script>' + IPKVM_STORAGE_SHIM + '</script>';
                const head = data.match(/<head[^>]*>/i);
                if (head != null) { data = data.substring(0, head.index + head[0].length) + shim + data.substring(head.index + head[0].length); } else { data = shim + data; }
            }
            resx.end(data);
        });
    }

    function logConnection(wsClient) {
        const kvmport = wsClient.kvmport
        const reqinfo = wsClient.reqinfo;
        var event = { etype: 'relay', action: 'relaylog', domain: reqinfo.domain, userid: reqinfo.userid, username: reqinfo.username, msgid: 15, msgArgs: [kvmport.portid, reqinfo.clientIp, kvmport.portNo], msg: 'Started desktop session' + ' \"' + kvmport.portid + '\" from ' + reqinfo.clientIp + ' to ' + kvmport.portNo, protocol: 2, nodeid: reqinfo.nodeid };
        parent.parent.DispatchEvent(['*', reqinfo.userid, reqinfo.nodeid, kvmport.meshid], obj, event);
    }

    function logDisconnection(wsClient) {
        const kvmport = wsClient.kvmport
        const reqinfo = wsClient.reqinfo;
        var event = { etype: 'relay', action: 'relaylog', domain: reqinfo.domain, userid: reqinfo.userid, username: reqinfo.username, msgid: 11, msgArgs: [kvmport.portid, reqinfo.clientIp, kvmport.portNo, Math.floor((Date.now() - kvmport.connectionStart) / 1000)], msg: 'Ended desktop session' + ' \"' + kvmport.portid + '\" from ' + reqinfo.clientIp + ' to ' + kvmport.portNo + ', ' + Math.floor((Date.now() - kvmport.connectionStart) / 1000) + ' second(s)', protocol: 2, nodeid: reqinfo.nodeid, bytesin: kvmport.bytesIn, bytesout: kvmport.bytesOut };
        parent.parent.DispatchEvent(['*', reqinfo.userid, reqinfo.nodeid, kvmport.meshid], obj, event);

        delete kvmport.bytesIn;
        delete kvmport.bytesOut;
        delete kvmport.connectionStart;
        delete wsClient.reqinfo;
    }

    // Handle a IP-KVM HTTP websocket request
    obj.handleIpKvmWebSocket = function (domain, reqinfo, ws, req) {
        ws._socket.pause();
        //console.log('handleIpKvmWebSocket', reqinfo.preurl);

        if (reqinfo.kvmport.wsClient != null) {
            // Relay already open
            //console.log('IPKVM Relay already present');
            try { ws.close(); } catch (ex) { }
        } else {
            // Setup a websocket-to-websocket relay
            try {
                const options = {
                    rejectUnauthorized: false,
                    servername: 'raritan', // We set this to remove the IP address warning from NodeJS.
                    headers: { Cookie: 'pp_session_id=' + obj.authCookie + '; view_length=32' }
                };
                parent.parent.debug('relay', 'IPKVM: Relay connecting to: wss://' + hostname + ':' + port + '/rfb');
                const WebSocket = require('ws');
                reqinfo.kvmport.wsClient = new WebSocket('wss://' + hostname + ':' + port + '/rfb', options);
                reqinfo.kvmport.wsClient.wsBrowser = ws;
                ws.wsClient = reqinfo.kvmport.wsClient;
                reqinfo.kvmport.wsClient.kvmport = reqinfo.kvmport;
                reqinfo.kvmport.wsClient.reqinfo = reqinfo;
                reqinfo.kvmport.connectionStart = Date.now();
                reqinfo.kvmport.bytesIn = 0;
                reqinfo.kvmport.bytesOut = 0;
                logConnection(reqinfo.kvmport.wsClient);

                reqinfo.kvmport.wsClient.on('open', function () {
                    parent.parent.debug('relay', 'IPKVM: Relay websocket open');
                    this.wsBrowser.on('message', function (data) {
                        //console.log('KVM browser data', data.toString('hex'), data.toString('utf8'));

                        // Replace the authentication command that used the dummy cookie with a command that has the correct hash
                        if ((this.xAuthNonce != null) && (this.xAuthNonce != 1) && (data.length == 67) && (data[0] == 0x21) && (data[1] == 0x41)) {
                            const hash = Buffer.from(require('crypto').createHash('sha256').update(this.xAuthNonce + obj.authCookie).digest().toString('hex'));
                            data = Buffer.alloc(67);
                            data[0] = 0x21; // Auth Command
                            data[1] = 0x41; // Length
                            hash.copy(data, 2); // Hash
                            this.xAuthNonce = 1;
                        }

                        // Check the port name
                        if ((data[0] == 0x89) && (data.length > 4)) {
                            const portNameLen = (data[2] << 8) + data[3];
                            if (data.length == (4 + portNameLen)) {
                                const portName = data.slice(4).toString('utf8');
                                if (reqinfo.kvmport.portid != portName) {
                                    // The browser required an unexpected port for remote control, disconnect not.
                                    try { this._socket.close(); } catch (ex) { }
                                    return;
                                }
                            }
                        }

                        try { this.wsClient.kvmport.bytesOut += data.length; } catch (ex) { }
                        this._socket.pause();
                        try { this.wsClient.send(data); } catch (ex) { }
                        this._socket.resume();
                    });
                    this.wsBrowser.on('close', function () {
                        parent.parent.debug('relay', 'IPKVM: Relay browser websocket closed');

                        // Clean up
                        if (this.wsClient) {
                            logDisconnection(this.wsClient);
                            try { this.wsClient.close(); } catch (ex) { }
                            try {
                                if (this.wsClient.kvmport) {
                                    delete this.wsClient.kvmport.wsClient;
                                    delete this.wsClient.kvmport;
                                }
                                delete this.wsClient.wsBrowser;
                                delete this.wsClient;
                            } catch (ex) { console.log(ex); }
                        }
                    });
                    this.wsBrowser.on('error', function (err) {
                        parent.parent.debug('relay', 'IPKVM: Relay browser websocket error: ' + err);
                    });
                    this.wsBrowser._socket.resume();
                });
                reqinfo.kvmport.wsClient.on('message', function (data) { // Make sure to handle flow control.
                    //console.log('KVM switch data', data, data.length, data.toString('hex'));

                    // If the data start with 0x21 and 0x41 followed by {SHA256}, store the authenticate nonce
                    if ((this.wsBrowser.xAuthNonce == null) && (data.length == 67) && (data[0] == 0x21) && (data[1] == 0x41) && (data[2] == 0x7b) && (data[3] == 0x53) && (data[4] == 0x48)) {
                        this.wsBrowser.xAuthNonce = data.slice(2).toString().substring(0, 64);
                    }

                    try { this.wsBrowser.wsClient.kvmport.bytesIn += data.length; } catch (ex) { }
                    this._socket.pause();
                    try { this.wsBrowser.send(data); } catch (ex) { }
                    this._socket.resume();
                });
                reqinfo.kvmport.wsClient.on('close', function () {
                    parent.parent.debug('relay', 'IPKVM: Relay websocket closed');

                    // Clean up
                    try {
                        if (this.wsBrowser) {
                            logDisconnection(this.wsBrowser.wsClient);
                            try { this.wsBrowser.close(); } catch (ex) { }
                            delete this.wsBrowser.wsClient; delete this.wsBrowser;
                        }
                        if (this.kvmport) { delete this.kvmport.wsClient; delete this.kvmport; }
                    } catch (ex) { console.log(ex); }
                });
                reqinfo.kvmport.wsClient.on('error', function (err) {
                    parent.parent.debug('relay', 'IPKVM: Relay websocket error: ' + err);

                });
            } catch (ex) { console.log(ex); }
        }
    }

    return obj;
}




// Create WebPowerSwitch Manager
function CreateWebPowerSwitch(parent, hostname, port, username, password) {
    port = 80;
    const https = require('http');
    const crypto = require('crypto');
    const obj = {};
    var updateTimer = null;
    var retryTimer = null;
    var challenge = null;
    var challengeRetry = 0;
    var nonceCounter = 1;

    obj.state = 0; // 0 = Disconnected, 1 = Connecting, 2 = Connected
    obj.ports = [];
    obj.portCount = 0;
    obj.started = false;

    obj.onStateChanged = null;
    obj.onPortsChanged = null;

    function onCheckServerIdentity(cert) {
        console.log('TODO: Certificate Check');
    }

    obj.start = function () {
        if (obj.started) return;
        obj.started = true;
        if (obj.state == 0) {
            if (obj.relayid) {
                obj.router = CreateMiniRouter(parent, obj.relayid, hostname, port);
                obj.router.start(function () { connect(); });
            } else {
                connect();
            }
        }
    }

    obj.stop = function () {
        if (!obj.started) return;
        obj.started = false;
        if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
        setState(0);
        obj.ports = [];
        if (obj.router) { obj.router.stop(); delete obj.router; }
    }

    // If the relay device has changed, update our router
    obj.updateRelayId = function (relayid) {
        obj.relayid = relayid;
        if (obj.router != null) { obj.router.nodeid = relayid; }
    }

    function setState(newState) {
        if (obj.state == newState) return;
        obj.state = newState;
        if (obj.onStateChanged != null) { obj.onStateChanged(obj, newState); }
        if ((newState == 2) && (updateTimer == null)) { updateTimer = setInterval(obj.update, 10000); }
        if ((newState != 2) && (updateTimer != null)) { clearInterval(updateTimer); updateTimer = null; }
        if ((newState == 0) && (obj.started == true) && (retryTimer == null)) { retryTimer = setTimeout(connect, 20000); }
        if (newState == 0) { obj.ports = []; obj.portCount = 0; }
    }

    function connect() {
        if (obj.state != 0) return;
        if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
        setState(1); // 1 = Connecting
        obj.update();
    }

    obj.update = function () {
        obj.fetch('/restapi/relay/outlets/all;/=name,physical_state/', 'GET', null, null, function (sender, tag, rdata, res) {
            if (res.statusCode == 207) {
                var rdata2 = null;
                if (rdata != null) { try { rdata2 = JSON.parse(rdata); } catch (ex) { } }
                if (Array.isArray(rdata2)) {
                    obj.portCount = (rdata2.length / 2);
                    setState(2); // 2 = Connected
                    const updatedPorts = [];
                    for (var i = 0; i < (rdata2.length / 2); i++) {
                        const portname = rdata2[i * 2];
                        const portstate = rdata2[(i * 2) + 1];
                        var portchanged = false;
                        if (obj.ports[i] == null) {
                            // Add the port
                            obj.ports[i] = { PortNumber: i + 1, PortId: 'p' + i, Name: portname, Status: 1, State: portstate, Class: 'PDU' };
                            portchanged = true;
                        } else {
                            // Update the port
                            const port = obj.ports[i];
                            if (port.Name != portname) { port.Name = portname; portchanged = true; }
                            if (port.State != portstate) { port.State = portstate; portchanged = true; }
                        }
                        if (portchanged) { updatedPorts.push(i); }
                    }
                    if ((updatedPorts.length > 0) && (obj.onPortsChanged != null)) { obj.onPortsChanged(obj, updatedPorts); }
                } else {
                    setState(0); // 0 = Disconnected
                }
            } else {
                setState(0); // 0 = Disconnected
            }
        });
    }

    obj.powerOperation = function (event) {
        if (typeof event.portnum != 'number') return;
        if (event.action == 'turnon') { setPowerState(event.portnum - 1, true); }
        else if (event.action == 'turnoff') { setPowerState(event.portnum - 1, false); }
    }

    function setPowerState(port, state, func) {
        obj.fetch('/restapi/relay/outlets/' + port + '/state/', 'PUT', 'value=' + state, null, function (sender, tag, rdata, res) {
            if (res.statusCode == 204) { obj.update(); }
        });
    }

    obj.fetch = function (url, method, data, tag, func) {
        if (obj.state == 0) return;
        if (typeof data == 'string') { data = Buffer.from(data); }

        var rdata = [];
        const options = {
            hostname: obj.router ? 'localhost' : hostname,
            port: obj.router ? obj.router.tcpServerPort : port,
            rejectUnauthorized: false,
            checkServerIdentity: onCheckServerIdentity,
            path: url,
            method: method,
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'accept': 'application/json',
                'X-CSRF': 'x'
            }
        }

        if (data != null) { options.headers['Content-Length'] = data.length; }

        if (challenge != null) {
            const buf = Buffer.alloc(10);
            challenge.cnonce = crypto.randomFillSync(buf).toString('hex');
            challenge.nc = nonceCounter++;
            const ha1 = crypto.createHash('md5');
            ha1.update([username, challenge.realm, password].join(':'));
            var xha1 = ha1.digest('hex')
            const ha2 = crypto.createHash('md5');
            ha2.update([options.method, options.path].join(':'));
            var xha2 = ha2.digest('hex');
            const response = crypto.createHash('md5');
            response.update([xha1, challenge.nonce, challenge.nc, challenge.cnonce, challenge.qop, xha2].join(':'));
            var requestParams = {
                "username": username,
                "realm": challenge.realm,
                "nonce": challenge.nonce,
                "uri": options.path,
                "response": response.digest('hex'),
                "cnonce": challenge.cnonce,
                "opaque": challenge.opaque
            };
            options.headers = options.headers || {};
            options.headers.Authorization = renderDigest(requestParams) + ', algorithm=MD5, nc=' + challenge.nc + ', qop=' + challenge.qop;
        }

        const req = https.request(options, function (res) {
            if (obj.state == 0) return;
            //console.log('res.statusCode', res.statusCode);
            //if (res.statusCode != 200) { console.log(res.statusCode, res.headers, Buffer.concat(data).toString()); setState(0); return; }
            res.on('data', function (d) { rdata.push(d); });
            res.on('end', function () {
                if (res.statusCode == 401) {
                    // Only reset the retry counter on a non-401 answer, otherwise a device that always answers 401 makes us retry forever.
                    challengeRetry++;
                    if (challengeRetry > 4) { setState(0); return; }
                    challenge = parseChallenge(res.headers['www-authenticate']);
                    if (challenge == null) { setState(0); return; } // Missing or malformed digest challenge, treat as a disconnect.
                    obj.fetch(url, method, data, tag, func);
                    return;
                } else {
                    challengeRetry = 0;
                    // This line is used for debugging only, used to swap a file.
                    func(obj, tag, Buffer.concat(rdata), res);
                }
            });
        });
        req.on('error', function (error) { setState(0); });
        req.on('timeout', function () { setState(0); });
        if (data) { req.write(data); }
        req.end();
    }

    function parseChallenge(header) {
        if (Array.isArray(header)) { header = header.join(', '); }
        if ((typeof header != 'string') || (header.indexOf('Digest ') < 0)) return null;
        header = header.replace('qop="auth,auth-int"', 'qop="auth"'); // We don't support auth-int yet, easiest way to get rid of it.
        const prefix = 'Digest ';
        const challenge = header.substr(header.indexOf(prefix) + prefix.length);
        const parts = challenge.split(',');
        const length = parts.length;
        const params = {};
        for (var i = 0; i < length; i++) {
            var part = parts[i].match(/^\s*?([a-zA-Z0-0]+)="(.*)"\s*?$/);
            if (part && part.length > 2) { params[part[1]] = part[2]; }
        }
        return params;
    }

    function renderDigest(params) {
        const parts = [];
        for (var i in params) { parts.push(i + '="' + params[i] + '"'); }
        return 'Digest ' + parts.join(', ');
    }

    return obj;
}


// Create PiKVM Manager
// Talks to the kvmd API of a PiKVM (https://github.com/pikvm/kvmd) and serves a small viewer from MeshCentral itself.
// The PiKVM web interface is never proxied: the browser only gets the viewer page, the MJPEG stream and a filtered websocket.
function CreatePiKvmManager(parent, hostname, port, username, password) {
    const https = require('https');
    const obj = {};
    const relays = {}; // Active stream and websocket relays, id --> close function
    const viewers = {}; // Active websocket relays, id --> session
    var relayNextId = 1;
    var updateTimer = null;
    var retryTimer = null;

    const MESHRIGHT_REMOTEVIEWONLY = 0x00000100;
    const MESHRIGHT_DESKLIMITEDINPUT = 0x00001000;
    const MESHRIGHT_ADMIN = 0xFFFFFFFF;
    const PIKVM_PORTID = 'pikvm'; // Never changes, so the node id of the single port stays the same
    const PIKVM_MAXRESPONSE = 1048576; // Largest REST answer we accept from the device
    const PIKVM_MAXEVENT = 65536; // Largest websocket event we relay
    const PIKVM_MAXBUFFER = 1048576; // Most bytes we queue for a websocket peer that is not reading

    // Key names kvmd accepts, these are web KeyboardEvent.code values (kvmd/keyboard/mappings.py, WEB_TO_EVDEV)
    const PIKVM_KEYS = {};
    ('KeyA,KeyB,KeyC,KeyD,KeyE,KeyF,KeyG,KeyH,KeyI,KeyJ,KeyK,KeyL,KeyM,KeyN,KeyO,KeyP,KeyQ,KeyR,KeyS,KeyT,KeyU,KeyV,KeyW,KeyX,KeyY,KeyZ,'
        + 'Digit1,Digit2,Digit3,Digit4,Digit5,Digit6,Digit7,Digit8,Digit9,Digit0,Enter,Escape,Backspace,Tab,Space,Minus,Equal,BracketLeft,BracketRight,'
        + 'Backslash,Semicolon,Quote,Backquote,Comma,Period,Slash,CapsLock,F1,F2,F3,F4,F5,F6,F7,F8,F9,F10,F11,F12,PrintScreen,Insert,Home,PageUp,Delete,'
        + 'End,PageDown,ArrowRight,ArrowLeft,ArrowDown,ArrowUp,ControlLeft,ShiftLeft,AltLeft,MetaLeft,ControlRight,ShiftRight,AltRight,MetaRight,Pause,'
        + 'ScrollLock,NumLock,ContextMenu,NumpadDivide,NumpadMultiply,NumpadSubtract,NumpadAdd,NumpadEnter,Numpad1,Numpad2,Numpad3,Numpad4,Numpad5,'
        + 'Numpad6,Numpad7,Numpad8,Numpad9,Numpad0,NumpadDecimal,Power,IntlBackslash,IntlYen,IntlRo,KanaMode,Convert,NonConvert,AudioVolumeMute,'
        + 'AudioVolumeUp,AudioVolumeDown,F13,F14,F15,F16,F17,F18,F19,F20,F21,F22,F23,F24').split(',').forEach(function (k) { PIKVM_KEYS[k] = 1; });
    // Keys left to a user with the "limited input" right, the same ones the desktop of an agent device lets thru: no modifier, function or system keys
    const PIKVM_LIMITED_KEYS = {};
    ('KeyA,KeyB,KeyC,KeyD,KeyE,KeyF,KeyG,KeyH,KeyI,KeyJ,KeyK,KeyL,KeyM,KeyN,KeyO,KeyP,KeyQ,KeyR,KeyS,KeyT,KeyU,KeyV,KeyW,KeyX,KeyY,KeyZ,'
        + 'Digit1,Digit2,Digit3,Digit4,Digit5,Digit6,Digit7,Digit8,Digit9,Digit0,Enter,Backspace,Space,Insert,Home,PageUp,Delete,End,PageDown,'
        + 'ArrowRight,ArrowLeft,ArrowDown,ArrowUp').split(',').forEach(function (k) { PIKVM_LIMITED_KEYS[k] = 1; });
    const PIKVM_BUTTONS = { left: 1, right: 1, middle: 1, up: 1, down: 1 }; // kvmd/mouse.py, MOUSE_TO_EVDEV
    const PIKVM_DEVICE_EVENTS = { hid: 1, atx: 1, streamer: 1, pong: 1 }; // Device events the viewer is allowed to see
    const PIKVM_STREAM_FLAGS = ['advance_headers', 'dual_final_frames']; // uStreamer browser workarounds the viewer may ask for

    obj.state = 0; // 0 = Disconnected, 1 = Connecting, 2 = Connected
    obj.ports = [];
    obj.portCount = 0;
    obj.started = false;
    obj.landingPath = '/viewer'; // Where a remote control request lands, relative to the port URL
    obj.kvmdVersion = null;

    // Events
    obj.onStateChanged = null;
    obj.onPortsChanged = null;

    obj.start = function () {
        if (obj.started) return;
        obj.started = true;
        if (obj.state == 0) {
            if (obj.relayid) {
                obj.router = CreateMiniRouter(parent, obj.relayid, hostname, port);
                obj.router.start(function () { connect(); });
            } else {
                connect();
            }
        }
    }

    obj.stop = function () {
        if (!obj.started) return;
        obj.started = false;
        if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
        setState(0);
        obj.ports = [];
        for (var i in relays) { relays[i](); } // Close all viewer sessions
        if (obj.router) { obj.router.stop(); delete obj.router; }
    }

    // If the relay device has changed, update our router
    obj.updateRelayId = function (relayid) {
        obj.relayid = relayid;
        if (obj.router != null) { obj.router.nodeid = relayid; }
    }

    function setState(newState) {
        if (obj.state == newState) return;
        obj.state = newState;
        if (obj.onStateChanged != null) { obj.onStateChanged(obj, newState); }
        if ((newState == 2) && (updateTimer == null)) { updateTimer = setInterval(obj.update, 10000); }
        if ((newState != 2) && (updateTimer != null)) { clearInterval(updateTimer); updateTimer = null; }
        if ((newState == 0) && (obj.started == true) && (retryTimer == null)) { retryTimer = setTimeout(connect, 20000); }
        if (newState == 0) { obj.ports = []; obj.portCount = 0; }
    }

    function connect() {
        if ((obj.state != 0) || (obj.started != true)) return;
        if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
        setState(1); // 1 = Connecting
        authenticate(function (ok) {
            if (obj.state != 1) return;
            if (ok !== true) { setState(0); return; }
            obj.update();
        });
    }

    // Authentication hook, called before the first request of every connection attempt.
    // Header authentication has nothing to set up: kvmd checks the X-KVMD-User and X-KVMD-Passwd headers on each request.
    // Token login plugs in here: POST /api/auth/login with user and passwd (the password followed by the TOTP code when
    // 2FA is on), keep the auth_token cookie of the answer, have getAuthHeaders() return it as a Cookie header, then call func(true).
    function authenticate(func) {
        func(true);
    }

    // Credentials for the device. Every outbound request (REST, MJPEG stream, websocket) gets its headers from here and nowhere else.
    function getAuthHeaders() {
        return { 'X-KVMD-User': username, 'X-KVMD-Passwd': password };
    }

    // The device answered 401 or 403. Drop the connection, the reconnect timer will run authenticate() again.
    function onAuthRejected() {
        parent.parent.debug('relay', 'PiKVM: Authentication rejected by ' + hostname);
        setState(0);
    }

    function isAuthRejected(res) {
        return ((res.statusCode == 401) || (res.statusCode == 403));
    }

    // When relayed thru an agent, all traffic to the device goes to the local port of the router
    function deviceHost() { return obj.router ? 'localhost' : hostname; }
    function devicePort() { return obj.router ? obj.router.tcpServerPort : port; }

    function deviceRequestOptions(url, method) {
        return { hostname: deviceHost(), port: devicePort(), rejectUnauthorized: false, path: url, method: method, headers: getAuthHeaders() };
    }

    obj.update = function () {
        obj.fetch('/api/info', 'GET', null, function (sender, tag, data, res) {
            const info = parseApiResult(data, res);
            if (info == null) { setState(0); return; }
            obj.fetch('/api/atx', 'GET', null, function (sender, tag, data, res) {
                const atx = parseApiResult(data, res);
                if (atx == null) { setState(0); return; }

                // The port is named after the hostname the device reports, if any
                var name = hostname;
                if (isObject(info.meta) && isObject(info.meta.server) && (typeof info.meta.server.host == 'string') && (info.meta.server.host.trim().length > 0)) { name = info.meta.server.host.trim().substring(0, 256); }
                if (isObject(info.system) && isObject(info.system.kvmd) && (typeof info.system.kvmd.version == 'string')) { obj.kvmdVersion = info.system.kvmd.version.substring(0, 32); }

                // Power state of the controlled computer, only known if the device has ATX control
                var power = null;
                if ((atx.enabled === true) && isObject(atx.leds) && (typeof atx.leds.power == 'boolean')) { power = atx.leds.power; }

                obj.portCount = 1;
                setState(2); // 2 = Connected
                var portchanged = false;
                if (obj.ports[0] == null) {
                    // Add the port
                    obj.ports[0] = { PortNumber: 1, PortId: PIKVM_PORTID, Name: name, Status: 1, Class: 'KVM', Type: 'PiKVM', StatAvailable: 0, Power: power };
                    portchanged = true;
                } else {
                    // Update the port
                    const kport = obj.ports[0];
                    if (kport.Name != name) { kport.Name = name; portchanged = true; }
                    if (kport.Power !== power) { kport.Power = power; portchanged = true; }
                }
                if (portchanged && (obj.onPortsChanged != null)) { obj.onPortsChanged(obj, [0]); }
            });
        });
    }

    function isObject(x) { return ((x != null) && (typeof x == 'object') && !Array.isArray(x)); }

    // kvmd wraps every JSON answer as { ok: true, result: { ... } }
    function parseApiResult(data, res) {
        if (res.statusCode != 200) return null;
        var r = null;
        try { r = JSON.parse(data.toString()); } catch (ex) { return null; }
        if (!isObject(r) || (r.ok !== true) || !isObject(r.result)) return null;
        return r.result;
    }

    obj.powerOperation = function (event) {
        var action = null;
        // meshuser.js sends 'turnoff' for every power action on a IP-KVM node (reset, sleep...), only power off (2) is one
        if (event.action == 'turnon') { action = 'on'; } else if ((event.action == 'turnoff') && (event.actiontype === 2)) { action = 'off'; }
        if (action == null) return;
        obj.fetch('/api/atx/power?action=' + action, 'POST', null, function (sender, tag, data, res) {
            if (res.statusCode == 200) { obj.update(); }
        });
    }

    obj.fetch = function (url, method, tag, func) {
        if (obj.state == 0) return;

        var rdata = [], rlen = 0, req = null;
        const options = deviceRequestOptions(url, method);
        options.timeout = 15000;
        try {
            req = https.request(options, function (res) {
                if (obj.state == 0) { res.resume(); return; }
                if (isAuthRejected(res)) { res.resume(); onAuthRejected(); return; }
                res.on('data', function (d) {
                    rlen += d.length;
                    if (rlen > PIKVM_MAXRESPONSE) { req.destroy(new Error('Response too large')); return; }
                    rdata.push(d);
                });
                res.on('end', function () {
                    if (obj.state == 0) return;
                    func(obj, tag, Buffer.concat(rdata), res);
                });
                res.on('close', function () { if (!res.complete) { setState(0); } }); // The connection closed in the middle of the answer, this gives no 'end' and no error
            });
        } catch (ex) { setState(0); return; } // Invalid request, for example credentials that cannot be sent as HTTP headers
        req.on('error', function (error) { setState(0); });
        req.on('timeout', function () { req.destroy(new Error('Timeout')); });
        req.end();
    }

    // Handle a IP-KVM HTTP get request
    obj.handleIpKvmGet = function (domain, reqinfo, req, res, next) {
        if (reqinfo.relurl == '/') { res.redirect(reqinfo.preurl + obj.landingPath); return; }
        if (reqinfo.relurl == obj.landingPath) { sendViewer(reqinfo, res); return; }
        if (reqinfo.relurl == '/stream') { relayStream(reqinfo, req, res); return; }
        res.sendStatus(404); // No other device path is reachable from the browser
    }

    // True if this user may send keyboard and mouse input
    function hasInputRights(reqinfo) {
        if (reqinfo.rights === MESHRIGHT_ADMIN) return true;
        return ((typeof reqinfo.rights == 'number') && ((reqinfo.rights & MESHRIGHT_REMOTEVIEWONLY) == 0));
    }

    // True if this user may only send the limited set of keys
    function hasLimitedInput(reqinfo) {
        return ((reqinfo.rights !== MESHRIGHT_ADMIN) && ((reqinfo.rights & MESHRIGHT_DESKLIMITEDINPUT) != 0));
    }

    function escapeHtml(str) {
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    // The viewer runs in a sandboxed, opaque origin like all IP-KVM content: no cookies, no storage, and all its URLs carry the access token.
    function sendViewer(reqinfo, res) {
        const name = escapeHtml(reqinfo.kvmport.name);
        const config = JSON.stringify({ preurl: reqinfo.preurl, viewonly: !hasInputRights(reqinfo), limited: hasLimitedInput(reqinfo) }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
        const page = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + name + ' - PiKVM</title>'
            + '<style>html,body{margin:0;height:100%;background:#111;color:#ddd;font-family:sans-serif;font-size:13px;overflow:hidden}'
            + '#bar{height:28px;line-height:28px;padding:0 8px;background:#222;white-space:nowrap;overflow:hidden}#bar span{margin-right:16px}'
            + '#view{position:absolute;top:28px;left:0;right:0;bottom:0;text-align:center}'
            + '#screen{max-width:100%;max-height:100%;cursor:crosshair;-webkit-user-select:none;user-select:none}</style></head><body>'
            + '<div id="bar"><span>' + name + '</span><span id="status"></span><span id="power"></span><button id="cad" type="button" style="display:none">Ctrl+Alt+Del</button></div>'
            + '<div id="view"><img id="screen" alt="" draggable="false"></div>'
            + '<script>(' + piKvmViewerMain.toString() + ')(' + config + ');</script></body></html>';
        res.set('Content-Type', 'text/html; charset=utf-8');
        res.set('Content-Security-Policy', IPKVM_DEVICE_CSP);
        res.set('X-Content-Type-Options', 'nosniff');
        res.set('Referrer-Policy', 'no-referrer'); // The URL carries an access token
        res.set('Cache-Control', 'no-store');
        res.end(page);
    }

    // Pipe the MJPEG stream of the device to the browser. This is not buffered.
    function relayStream(reqinfo, req, res) {
        // The viewer may only ask for the known uStreamer browser workaround flags
        var query = [], ureq = null, relayId = relayNextId++, browserGone = false;
        for (var i in PIKVM_STREAM_FLAGS) { if (req.query[PIKVM_STREAM_FLAGS[i]] === '1') { query.push(PIKVM_STREAM_FLAGS[i] + '=1'); } }
        try {
            ureq = https.request(deviceRequestOptions('/streamer/stream' + ((query.length > 0) ? ('?' + query.join('&')) : ''), 'GET'), function (ures) {
                if (ures.statusCode != 200) {
                    if (isAuthRejected(ures)) { onAuthRejected(); }
                    ureq.destroy();
                    if (!res.headersSent) { res.sendStatus(502); }
                    return;
                }
                if (ures.headers['content-type']) { res.set('Content-Type', ures.headers['content-type']); }
                // This content comes from the KVM device, so it gets the same sandbox as the other device content.
                res.set('Content-Security-Policy', IPKVM_DEVICE_CSP);
                res.set('X-Content-Type-Options', 'nosniff');
                res.set('Referrer-Policy', 'no-referrer'); // The URL carries an access token
                res.set('Cache-Control', 'no-store, no-transform');
                ures.on('close', function () {
                    res.end();
                    // The device ended the stream. A browser does not report the end of a MJPEG picture, so tell the viewers to ask for it again.
                    if (!browserGone) { for (var i in viewers) { relaySend(viewers[i], viewers[i].ws, '{"event_type":"stream_end","event":{}}'); } }
                });
                ures.pipe(res);
            });
        } catch (ex) { res.sendStatus(502); return; }
        relays[relayId] = function () { ureq.destroy(); };
        ureq.on('error', function (error) { if (!res.headersSent) { res.sendStatus(502); } else { res.destroy(); } });
        ureq.on('close', function () { delete relays[relayId]; });
        res.on('close', function () { browserGone = true; ureq.destroy(); }); // The browser went away
        ureq.end();
    }

    function isIntInRange(v, min, max) { return ((typeof v == 'number') && Number.isInteger(v) && (v >= min) && (v <= max)); }

    // Returns a clean copy of a browser event if it is a well-formed HID event kvmd accepts over its websocket, null otherwise.
    // Shapes are from kvmd/apps/kvmd/api/hid.py and kvmd/apps/kvmd/server.py.
    function cleanHidEvent(msg, limited) {
        if (!isObject(msg) || (typeof msg.event_type != 'string') || !isObject(msg.event)) return null;
        const e = msg.event;
        var out = null;
        if (msg.event_type == 'key') {
            if ((typeof e.key != 'string') || (PIKVM_KEYS[e.key] !== 1) || (typeof e.state != 'boolean')) return null;
            if ((limited === true) && (PIKVM_LIMITED_KEYS[e.key] !== 1)) return null;
            out = { key: e.key, state: e.state };
            if (e.finish === true) { out.finish = true; }
        } else if (msg.event_type == 'mouse_button') {
            if ((typeof e.button != 'string') || (PIKVM_BUTTONS[e.button] !== 1) || (typeof e.state != 'boolean')) return null;
            out = { button: e.button, state: e.state };
        } else if (msg.event_type == 'mouse_move') {
            if (!isObject(e.to) || !isIntInRange(e.to.x, -32768, 32767) || !isIntInRange(e.to.y, -32768, 32767)) return null;
            out = { to: { x: e.to.x, y: e.to.y } };
        } else if ((msg.event_type == 'mouse_relative') || (msg.event_type == 'mouse_wheel')) {
            const deltas = Array.isArray(e.delta) ? e.delta : [e.delta], cleanDeltas = [];
            if ((deltas.length < 1) || (deltas.length > 64)) return null;
            for (var i = 0; i < deltas.length; i++) {
                if (!isObject(deltas[i]) || !isIntInRange(deltas[i].x, -127, 127) || !isIntInRange(deltas[i].y, -127, 127)) return null;
                cleanDeltas.push({ x: deltas[i].x, y: deltas[i].y });
            }
            out = { delta: Array.isArray(e.delta) ? cleanDeltas : cleanDeltas[0] };
            if (e.squash === true) { out.squash = true; }
        } else if (msg.event_type == 'ping') {
            out = {};
        } else {
            return null;
        }
        return { event_type: msg.event_type, event: out };
    }

    function logConnection(session) {
        const kvmport = session.reqinfo.kvmport, reqinfo = session.reqinfo;
        var event = { etype: 'relay', action: 'relaylog', domain: reqinfo.domain, userid: reqinfo.userid, username: reqinfo.username, msgid: 15, msgArgs: [kvmport.name, reqinfo.clientIp, hostname], msg: 'Started desktop session' + ' \"' + kvmport.name + '\" from ' + reqinfo.clientIp + ' to ' + hostname, protocol: 2, nodeid: reqinfo.nodeid };
        parent.parent.DispatchEvent(['*', reqinfo.userid, reqinfo.nodeid, kvmport.meshid], obj, event);
    }

    function logDisconnection(session) {
        const kvmport = session.reqinfo.kvmport, reqinfo = session.reqinfo;
        const seconds = Math.floor((Date.now() - session.connectionStart) / 1000);
        var event = { etype: 'relay', action: 'relaylog', domain: reqinfo.domain, userid: reqinfo.userid, username: reqinfo.username, msgid: 11, msgArgs: [kvmport.name, reqinfo.clientIp, hostname, seconds], msg: 'Ended desktop session' + ' \"' + kvmport.name + '\" from ' + reqinfo.clientIp + ' to ' + hostname + ', ' + seconds + ' second(s)', protocol: 2, nodeid: reqinfo.nodeid, bytesin: session.bytesIn, bytesout: session.bytesOut };
        parent.parent.DispatchEvent(['*', reqinfo.userid, reqinfo.nodeid, kvmport.meshid], obj, event);
    }

    // Send to one side of a viewer session. A peer that stopped reading gets its session closed, not an ever growing queue.
    function relaySend(session, socket, msg) {
        if (socket.bufferedAmount > PIKVM_MAXBUFFER) { session.close(); return; }
        try { socket.send(msg); } catch (ex) { }
    }

    // Handle a IP-KVM HTTP websocket request
    // Browser <-> MeshCentral <-> device /api/ws. Only filtered JSON events are relayed, in both directions.
    obj.handleIpKvmWebSocket = function (domain, reqinfo, ws, req) {
        if (reqinfo.relurl != '/ws') { try { ws.close(); } catch (ex) { } return; }

        const WebSocket = require('ws');
        const session = { reqinfo: reqinfo, ws: ws, id: relayNextId++, canInput: hasInputRights(reqinfo), limited: hasLimitedInput(reqinfo), open: false, closed: false, connectionStart: 0, bytesIn: 0, bytesOut: 0 };

        // Close both sides, this can be called many times
        function closeSession() {
            if (session.closed) return;
            session.closed = true;
            delete relays[session.id];
            delete viewers[session.id];
            if (session.open) { logDisconnection(session); }
            try { ws.close(); } catch (ex) { }
            if (session.wsDevice != null) { try { session.wsDevice.terminate(); } catch (ex) { } }
        }
        session.close = closeSession;
        relays[session.id] = closeSession;
        viewers[session.id] = session;

        // Browser side
        ws.on('message', function (data, isBinary) {
            // Nothing before the device is connected
            if ((session.open !== true) || (isBinary === true) || (data.length > PIKVM_MAXEVENT)) return;
            var msg = null;
            try { msg = cleanHidEvent(JSON.parse(data.toString()), session.limited); } catch (ex) { }
            if (msg == null) return;
            if ((session.canInput !== true) && (msg.event_type != 'ping')) return; // No input at all from a view-only user, only the keepalive
            msg = JSON.stringify(msg);
            session.bytesOut += msg.length;
            relaySend(session, session.wsDevice, msg);
        });
        ws.on('close', function () { parent.parent.debug('relay', 'PiKVM: Relay browser websocket closed'); closeSession(); });
        ws.on('error', function (err) { parent.parent.debug('relay', 'PiKVM: Relay browser websocket error: ' + err); closeSession(); });

        // Device side. "stream=1" counts this session as a video client, kvmd keeps the streamer running while there is one.
        try {
            parent.parent.debug('relay', 'PiKVM: Relay connecting to: wss://' + deviceHost() + ':' + devicePort() + '/api/ws');
            session.wsDevice = new WebSocket('wss://' + deviceHost() + ':' + devicePort() + '/api/ws?stream=1', { rejectUnauthorized: false, headers: getAuthHeaders() });
        } catch (ex) { closeSession(); return; }
        session.wsDevice.on('open', function () {
            if (session.closed) return;
            parent.parent.debug('relay', 'PiKVM: Relay websocket open');
            session.open = true;
            session.connectionStart = Date.now();
            logConnection(session);
        });
        session.wsDevice.on('message', function (data, isBinary) {
            if ((session.closed) || (isBinary === true) || (data.length > PIKVM_MAXEVENT)) return;
            var msg = null;
            try { msg = JSON.parse(data.toString()); } catch (ex) { return; }
            // Only relay the device events the viewer needs, never anything else (the "info" event for example describes the device authentication)
            if (!isObject(msg) || (typeof msg.event_type != 'string') || (PIKVM_DEVICE_EVENTS[msg.event_type] !== 1)) return;
            msg = JSON.stringify({ event_type: msg.event_type, event: msg.event });
            session.bytesIn += msg.length;
            relaySend(session, ws, msg);
        });
        session.wsDevice.on('unexpected-response', function (dreq, dres) {
            parent.parent.debug('relay', 'PiKVM: Relay websocket refused: ' + dres.statusCode);
            if (isAuthRejected(dres)) { onAuthRejected(); }
            try { dreq.destroy(); } catch (ex) { }
            closeSession();
        });
        session.wsDevice.on('close', function () { parent.parent.debug('relay', 'PiKVM: Relay websocket closed'); closeSession(); });
        session.wsDevice.on('error', function (err) { parent.parent.debug('relay', 'PiKVM: Relay websocket error: ' + err); closeSession(); });
    }

    return obj;
}

// Browser side of the PiKVM viewer. This function is not called by the server: its source is placed in the viewer page
// (see sendViewer), so it must only use what it gets as argument and what a browser provides.
function piKvmViewerMain(cfg) {
    var img = document.getElementById('screen'), statusEl = document.getElementById('status'), powerEl = document.getElementById('power'), cadEl = document.getElementById('cad');
    var ws = null, streamTimer = null, streamerOnline = false, moveTimer = null, pendingMove = null, lastWheel = 0, pressedKeys = {}, pressedButtons = {};
    var isMac = /Mac/.test(navigator.platform || navigator.userAgent);
    var buttonNames = ['left', 'middle', 'right', 'up', 'down']; // MouseEvent.button to kvmd button name

    function setStatus(text) { statusEl.textContent = text; }

    function send(type, event) {
        if ((ws != null) && (ws.readyState == 1)) { ws.send(JSON.stringify({ event_type: type, event: event })); }
    }

    // Video: the MJPEG stream is shown by a plain image
    function startStream() {
        if (streamTimer != null) { clearTimeout(streamTimer); streamTimer = null; }
        var ua = navigator.userAgent, flag = '';
        if (/Chrome|Chromium/.test(ua)) { flag = 'advance_headers=1&'; } else if (/Safari/.test(ua)) { flag = 'dual_final_frames=1&'; } // Same browser fixes as the PiKVM web client
        img.src = cfg.preurl + '/stream?' + flag + 'r=' + Date.now();
    }
    img.onerror = function () { if (streamTimer == null) { streamTimer = setTimeout(startStream, 3000); } };

    // Device events and input go thru a websocket
    function connect() {
        setStatus('Connecting...');
        ws = new WebSocket(((location.protocol == 'https:') ? 'wss://' : 'ws://') + location.host + cfg.preurl + '/ws');
        ws.onopen = function () {
            setStatus(cfg.viewonly ? 'Connected, view only' : 'Connected');
            // kvmd starts its streamer for this session, the picture is asked for once the device reports it running (see below), or after a while if it never does
            streamerOnline = false;
            if (streamTimer == null) { streamTimer = setTimeout(startStream, 3000); }
        };
        ws.onmessage = function (e) {
            var m = null;
            try { m = JSON.parse(e.data); } catch (ex) { return; }
            if ((m == null) || (m.event == null)) return;
            if (m.event_type == 'stream_end') { startStream(); } // From the server: the device ended the stream, the picture does not report that
            if ((m.event_type == 'streamer') && (m.event.streamer !== undefined)) {
                // "streamer" is null while the streamer of the device is not running. Updates only carry what changed.
                var online = (m.event.streamer != null);
                if (online && !streamerOnline) { startStream(); }
                streamerOnline = online;
            }
            if (m.event_type == 'atx') {
                var known = ((m.event.enabled === true) && (m.event.leds != null) && (typeof m.event.leds.power == 'boolean'));
                powerEl.textContent = known ? (m.event.leds.power ? 'Power: on' : 'Power: off') : '';
            }
        };
        ws.onclose = function () { ws = null; pressedKeys = {}; pressedButtons = {}; setStatus('Disconnected, retrying...'); setTimeout(connect, 3000); };
    }
    setInterval(function () { send('ping', {}); }, 10000);
    connect();
    if (cfg.viewonly) return;

    // Mouse, absolute position over the picture mapped to the -32768..32767 range kvmd uses
    function mousePos(e) {
        var r = img.getBoundingClientRect();
        if ((r.width < 2) || (r.height < 2)) return null;
        function map(v, size) { return Math.min(32767, Math.max(-32768, Math.round((v * 65535) / (size - 1)) - 32768)); }
        return { x: map(e.clientX - r.left, r.width), y: map(e.clientY - r.top, r.height) };
    }
    function flushMove() {
        if (moveTimer != null) { clearTimeout(moveTimer); moveTimer = null; }
        if (pendingMove != null) { send('mouse_move', { to: pendingMove }); pendingMove = null; }
    }
    function mouseButton(e, state) {
        var name = buttonNames[e.button];
        if (name == null) return;
        if (state) { pressedButtons[name] = 1; } else { if (pressedButtons[name] == null) return; delete pressedButtons[name]; }
        e.preventDefault();
        flushMove(); // The click must land where the pointer is
        send('mouse_button', { button: name, state: state });
    }
    img.addEventListener('mousemove', function (e) { pendingMove = mousePos(e); if (moveTimer == null) { moveTimer = setTimeout(flushMove, 20); } });
    img.addEventListener('mousedown', function (e) { pendingMove = mousePos(e); mouseButton(e, true); });
    document.addEventListener('mouseup', function (e) { mouseButton(e, false); });
    img.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    img.addEventListener('dragstart', function (e) { e.preventDefault(); });
    img.addEventListener('wheel', function (e) {
        e.preventDefault();
        var now = Date.now(), dx = 0, dy = 0;
        if ((now - lastWheel) < 50) return;
        lastWheel = now;
        if (e.deltaX > 0) { dx = -5; } else if (e.deltaX < 0) { dx = 5; }
        if (e.deltaY > 0) { dy = -5; } else if (e.deltaY < 0) { dy = 5; }
        if ((dx != 0) || (dy != 0)) { send('mouse_wheel', { delta: { x: dx, y: dy } }); }
    }, { passive: false });

    // Keyboard, kvmd key names are KeyboardEvent.code values
    document.addEventListener('keydown', function (e) {
        e.preventDefault();
        if (!e.code || e.repeat) return;
        pressedKeys[e.code] = 1;
        send('key', { key: e.code, state: true });
    });
    document.addEventListener('keyup', function (e) {
        e.preventDefault();
        if (!e.code) return;
        delete pressedKeys[e.code];
        // macOS gives no keyup for keys released while Cmd is held, so release them all when Cmd goes up (as the PiKVM web client does)
        if (isMac && ((e.code == 'MetaLeft') || (e.code == 'MetaRight'))) { releaseKeys(); }
        send('key', { key: e.code, state: false });
    });
    function releaseKeys() {
        for (var k in pressedKeys) { send('key', { key: k, state: false }); }
        pressedKeys = {};
    }
    window.addEventListener('blur', function () {
        // Do not leave keys or buttons held down on the remote computer
        releaseKeys();
        for (var b in pressedButtons) { send('mouse_button', { button: b, state: false }); }
        pressedButtons = {};
    });

    // The browser never gets Ctrl+Alt+Del, so there is a button for it
    if (!cfg.limited) { cadEl.style.display = ''; } // These keys are not in the limited input set
    cadEl.onclick = function () {
        var keys = ['ControlLeft', 'AltLeft', 'Delete'], i;
        for (i = 0; i < keys.length; i++) { send('key', { key: keys[i], state: true }); }
        for (i = keys.length - 1; i >= 0; i--) { send('key', { key: keys[i], state: false }); }
        cadEl.blur();
    };
}


// Mini TCP port router
function CreateMiniRouter(parent, nodeid, targetHost, targetPort) {
    const Net = require('net');
    const WebSocket = require('ws');
    const obj = {};
    const tcpSockets = {}
    obj.tcpServerPort = 0;
    obj.nodeid = nodeid;
    obj.targetHost = targetHost;
    obj.targetPort = targetPort;

    parent.parent.debug('relay', 'MiniRouter: Request relay for ' + obj.targetHost + ':' + obj.targetPort + ' thru ' + nodeid + '.');

    // Close a TCP socket and the coresponding web socket.
    function closeTcpSocket(tcpSocket) {
        if (tcpSockets[tcpSocket]) {
            delete tcpSockets[tcpSocket];
            try { tcpSocket.end(); } catch (ex) { console.log(ex); }
            if (tcpSocket.relaySocket) { try { tcpSocket.relaySocket.close(); } catch (ex) { console.log(ex); } }
            try { delete tcpSocket.relaySocket.tcpSocket; } catch (ex) { }
            try { delete tcpSocket.relaySocket; } catch (ex) { }
        }
    }

    // Close a web socket and the coresponding TCP socket.
    function closeWebSocket(webSocket) {
        const tcpSocket = webSocket.tcpSocket;
        if (tcpSocket) { closeTcpSocket(tcpSocket); }
    }

    // Start the looppback server
    obj.start = function(onReadyFunc) {
        obj.tcpServer = new Net.Server();
        obj.tcpServer.listen(0, 'localhost', function () {
            obj.tcpServerPort = obj.tcpServer.address().port;
            parent.parent.debug('relay', 'MiniRouter: Request for relay ' + obj.targetHost + ':' + obj.targetPort + ' started on port ' + obj.tcpServerPort);
            onReadyFunc(obj.tcpServerPort, obj);
        });
        obj.tcpServer.on('connection', function (socket) {
            tcpSockets[socket] = 1;
            socket.pause();
            socket.on('data', function (chunk) { // Make sure to handle flow control.
                const f = function sendDone() { sendDone.tcpSocket.resume(); }
                f.tcpSocket = this;
                if (this.relaySocket && this.relaySocket.active) { this.pause(); this.relaySocket.send(chunk, f); }
            });
            socket.on('end', function () { closeTcpSocket(this); });
            socket.on('close', function () { closeTcpSocket(this); });
            socket.on('error', function (err) { closeTcpSocket(this); });

            // Encode the device relay cookie. Note that there is no userid in this cookie.
            const domainid = obj.nodeid.split('/')[1];
            const cookie = parent.parent.encodeCookie({ nouser: 1, domainid: domainid, nodeid: obj.nodeid, tcpaddr: obj.targetHost, tcpport: obj.targetPort }, parent.parent.loginCookieEncryptionKey);
            const domain = parent.parent.config.domains[domainid];

            // Setup the correct URL with domain and use TLS only if needed.
            const options = { rejectUnauthorized: false };
            const protocol = (parent.parent.args.tlsoffload) ? 'ws' : 'wss';
            var domainadd = '';
            if ((domain.dns == null) && (domain.id != '')) { domainadd = domain.id + '/' }
            const url = protocol + '://localhost:' + parent.parent.args.port + '/' + domainadd + 'meshrelay.ashx?noping=1&hd=1&auth=' + cookie;  // TODO: &p=10, Protocol 10 is Web-RDP, Specify TCP routing protocol?
            parent.parent.debug('relay', 'MiniRouter: Connection websocket to ' + url);
            socket.relaySocket = new WebSocket(url, options);
            socket.relaySocket.tcpSocket = socket;
            socket.relaySocket.on('open', function () { parent.parent.debug('relay', 'MiniRouter: Relay websocket open'); });
            socket.relaySocket.on('message', function (data) { // Make sure to handle flow control.
                if (!this.active) {
                    if (data == 'c') {
                        // Relay Web socket is connected, start data relay
                        this.active = true;
                        this.tcpSocket.resume();
                    } else {
                        // Could not connect web socket, close it
                        closeWebSocket(this);
                    }
                } else {
                    // Relay more data
                    this._socket.pause();
                    const f = function sendDone() { sendDone.webSocket._socket.resume(); }
                    f.webSocket = this;
                    this.tcpSocket.write(data, f);
                }
            });
            socket.relaySocket.on('close', function (reasonCode, description) { parent.parent.debug('relay', 'MiniRouter: Relay websocket closed'); closeWebSocket(this); });
            socket.relaySocket.on('error', function (err) { parent.parent.debug('relay', 'MiniRouter: Relay websocket error: ' + err); closeWebSocket(this); });
        });
    }

    // Stop the looppback server and all relay sockets
    obj.stop = function () {
        for (var tcpSocket in tcpSockets) { closeTcpSocket(tcpSocket); }
        obj.tcpServer.close();
        obj.tcpServer = null;
    }

    return obj;
}

module.exports.CreateIPKVMManager = CreateIPKVMManager;
module.exports.CreateRaritanKX3Manager = CreateRaritanKX3Manager;
module.exports.CreatePiKvmManager = CreatePiKvmManager;
