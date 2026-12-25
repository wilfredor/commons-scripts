-- What the panel's RPC layer lets through to /usr/lib/oui-httpd/rpc/commonssweep. Its default
-- allows letters, digits and . -_:#/ only: a bot password's user name is Account@botname, a
-- category can have accents and brackets, and an address has what addresses have.
-- The module checks every value again; these only open the door.
return {
    set = {
        qi_queue = '^[^%c]-$',
        vi_queue = '^[^%c]-$',
        fp_queue = '^[^%c]-$',
        file_qi = '^[^%c]-$',
        file_vi = '^[^%c]-$',
        file_fp = '^[^%c]-$'
    },
    set_credentials = {
        user = '^[%w%. %-_@]-$',
        password = '^%w-$'
    },
    set_connection = {
        url = '^[^%c%s]-$',
        server = '^[^%c%s]-$',
        chat = '^[@%w_%-]-$',
        chat_name = '^[^%c]-$'
    }
}
