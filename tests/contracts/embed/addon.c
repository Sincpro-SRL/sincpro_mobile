#include <node_api.h>
#include <stdlib.h>
#include <string.h>
#include "runtime.h"
#include "paths.h"

static char *text(napi_env env, napi_value input) {
    size_t size;
    if (napi_get_value_string_utf8(env, input, NULL, 0, &size) != napi_ok) return NULL;
    char *data = malloc(size + 1);
    if (data && napi_get_value_string_utf8(env, input, data, size + 1, &size) == napi_ok && !memchr(data, 0, size))
        return data;
    free(data);
    return NULL;
}

static napi_value start(napi_env env, napi_callback_info info) {
    (void)info;
    SPStatus result = sp_start(paths, sizeof(paths) / sizeof(paths[0]), db);
    if (result != SP_OK) napi_throw_error(env, NULL, "CPython bootstrap failed");
    return NULL;
}

static napi_value dispatch(napi_env env, napi_callback_info info) {
    size_t count = 2;
    napi_value args[2], answer = NULL;
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 2) {
        napi_throw_type_error(env, NULL, "Expected a request and a nullable key");
        return NULL;
    }
    char *body = text(env, args[0]);
    char *key = text(env, args[1]);
    napi_valuetype type;
    if (!body || napi_typeof(env, args[1], &type) != napi_ok || (!key && type != napi_null)) {
        free(body);
        free(key);
        napi_throw_type_error(env, NULL, "Invalid request or idempotency key");
        return NULL;
    }
    char *reply = NULL;
    SPStatus result = sp_dispatch(body, key, &reply);
    free(body);
    free(key);
    if (result != SP_OK || napi_create_string_utf8(env, reply, NAPI_AUTO_LENGTH, &answer) != napi_ok)
        napi_throw_error(env, NULL, "CPython dispatch failed");
    sp_free(reply);
    return answer;
}

NAPI_MODULE_INIT() {
    napi_property_descriptor methods[] = {
        { "start", NULL, start, NULL, NULL, NULL, napi_default, NULL },
        { "dispatch", NULL, dispatch, NULL, NULL, NULL, napi_default, NULL }
    };
    napi_define_properties(env, exports, 2, methods);
    return exports;
}
