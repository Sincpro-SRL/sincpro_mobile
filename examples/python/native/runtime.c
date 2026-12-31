#define PY_SSIZE_T_CLEAN
#include <Python.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include "runtime.h"

static PyThreadState *worker;
static PyObject *runtime;
static pthread_t owner;
static pthread_mutex_t start_lock = PTHREAD_MUTEX_INITIALIZER;
static char *database_path;

static int initialize(const char *const paths[], size_t count) {
    PyConfig config;
    PyConfig_InitIsolatedConfig(&config);
    config.install_signal_handlers = 0;
    config.site_import = 0;
    config.write_bytecode = 0;
    config.module_search_paths_set = 1;
    int ok = 0;
    for (size_t i = 0; i < count; ++i) {
        if (!paths[i] || paths[i][0] != '/') goto done;
        wchar_t *path = Py_DecodeLocale(paths[i], NULL);
        if (!path) goto done;
        PyStatus status = PyWideStringList_Append(&config.module_search_paths, path);
        PyMem_RawFree(path);
        if (PyStatus_Exception(status)) goto done;
    }
    ok = !PyStatus_Exception(Py_InitializeFromConfig(&config));
done:
    PyConfig_Clear(&config);
    return ok;
}

static void release_worker(void) {
    if (PyErr_Occurred()) PyErr_Clear();
    PyThreadState *saved = PyEval_SaveThread();
    if (!worker) worker = saved;
}

SPStatus sp_start(const char *const paths[], size_t count, const char *database) {
    if (!paths || !count || !database || database[0] != '/') return SP_CONFIGURATION;
    pthread_mutex_lock(&start_lock);
    SPStatus status = SP_CONFIGURATION;
    if (worker) {
        if (!pthread_equal(owner, pthread_self())) {
            status = SP_WRONG_WORKER;
            goto done;
        }
        if (strcmp(database_path, database)) goto done;
        if (runtime) {
            status = SP_OK;
            goto done;
        }
        PyEval_RestoreThread(worker);
    } else {
        if (Py_IsInitialized()) goto done;
        char *copy = strdup(database);
        if (!copy) goto done;
        if (!initialize(paths, count)) {
            free(copy);
            goto done;
        }
        database_path = copy;
        owner = pthread_self();
    }
    PyObject *entry = PyImport_ImportModule("sincpro_entry");
    PyObject *candidate = entry ? PyObject_CallMethod(entry, "create", "s", database) : NULL;
    Py_XDECREF(entry);
    PyObject *started = candidate ? PyObject_CallMethod(candidate, "start", NULL) : NULL;
    if (started) {
        runtime = candidate;
        Py_DECREF(started);
        status = SP_OK;
    } else {
        Py_XDECREF(candidate);
        status = SP_STARTUP;
    }
    release_worker();
done:
    pthread_mutex_unlock(&start_lock);
    return status;
}

SPStatus sp_dispatch(const char *body, const char *key, char **reply) {
    if (!body || !reply) return SP_CONFIGURATION;
    *reply = NULL;
    pthread_mutex_lock(&start_lock);
    int allowed = runtime && pthread_equal(owner, pthread_self());
    pthread_mutex_unlock(&start_lock);
    if (!allowed) return SP_WRONG_WORKER;
    PyEval_RestoreThread(worker);
    PyObject *answer = PyObject_CallMethod(runtime, "dispatch", "sz", body, key);
    if (answer) {
        Py_ssize_t length;
        const char *utf8 = PyUnicode_AsUTF8AndSize(answer, &length);
        if (utf8 && !memchr(utf8, 0, (size_t)length)) *reply = strdup(utf8);
        Py_DECREF(answer);
    }
    release_worker();
    return *reply ? SP_OK : SP_DISPATCH;
}

void sp_free(char *reply) { free(reply); }
