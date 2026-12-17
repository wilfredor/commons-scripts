-- What the panel's RPC layer lets through to /usr/lib/oui-httpd/rpc/commonssweep. Its default
-- allows letters, digits and . -_:#/ only, and a bot password's user name is Account@botname.
-- The module checks every value again; these only open the door for the @.
return {
    set_credentials = {
        user = '^[%w%. %-_@]-$',
        password = '^%w-$'
    }
}
