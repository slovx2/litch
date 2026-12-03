// 两端运行真实权限钩子；只替换 React 调度和通道，覆盖没有目录和旧设备的退化路径。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from '../../../node_modules/esbuild/lib/main.js'

for (const platform of ['desktop', 'mobile']) {
  test(`${platform}：同 harness 记住、不同 harness 隔离，免确认与需确认声明分别生效；保存失败不阻断且确认只对本次有效`, async () => {
    let states = []
    let cursor = 0
    const opened = []
    const records = new Map()
    let available = true
    let failure = null
    let calls = 0
    let readFailure
    globalThis.__permissionHooks = {
      useState(initial) {
        const index = cursor++
        if (!(index in states)) states[index] = initial
        return [states[index], (value) => (states[index] = value)]
      },
    }
    const result = await build({
      entryPoints: [
        new URL(
          platform === 'desktop'
            ? '../src/composer/project-permission.ts'
            : '../../../apps/mobile/src/detail/composer/project-permission.ts',
          import.meta.url,
        ).pathname,
      ],
      bundle: true,
      write: false,
      format: 'esm',
      plugins: [
        {
          name: 'permission-hooks',
          setup(api) {
            const sources = {
              react: `export const useState=x=>globalThis.__permissionHooks.useState(x);
            export const useRef=x=>globalThis.__permissionHooks.useState({current:x})[0]; export const useCallback=x=>x; export const useEffect=f=>f();
            export const useSyncExternalStore=(_,read)=>read();`,
              '@litch/core': `export const permissionLevel=x=>[':read-only',':workspace',':danger-full-access'].includes(x)?x:null;
            export const keys={projectPermission:(d,p,h)=>'permission:'+JSON.stringify([d,p,h]),projectPermissionError:(d,p,h)=>'error:'+JSON.stringify([d,p,h])};`,
              '../../ui/i18n':
                'export const useT=()=>Object.assign(key=>key,{text:x=>x.key,said:x=>x.en});',
              '../app/appearance.ts':
                'export const useT=()=>Object.assign(key=>key,{text:x=>x.key,said:x=>x.en});',
              '../app/errors.ts': 'export const reasonOf=x=>x.message;',
            }
            api.onResolve({ filter: /.*/ }, ({ path }) =>
              path in sources ? { path, namespace: 'fixture' } : undefined,
            )
            api.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
              contents: sources[path],
            }))
          },
        },
      ],
    })
    try {
      const { useProjectPermission } = await import(
        `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
      )
      const services = {
        channel: {
          command: async (method, input) => {
            calls++
            assert.equal(method, 'projectPermission.set')
            if (!available) throw new Error('设备不支持项目权限，请升级设备服务')
            if (failure) throw typeof failure === 'string' ? new Error(failure) : failure
            records.set(
              `permission:${JSON.stringify([input.deviceId, input.cwd, input.harness])}`,
              {
                cwd: input.cwd,
                harness: input.harness,
                permission: input.permission,
                confirmedPermissions: input.confirmed ? [input.permission] : [],
              },
            )
          },
        },
        replica: {
          openProjectPermission: (d, p, h) => {
            opened.push([d, p, h])
            return () => {}
          },
          store: {
            subscribe: () => () => {},
            get: (key) =>
              key.startsWith('error:')
                ? readFailure
                : {
                    available,
                    record: available
                      ? (records.get(key) ?? {
                          cwd: key,
                          permission: null,
                          confirmedPermissions: [],
                        })
                      : null,
                  },
          },
        },
      }
      const render = (cwd = null, device = 'remote', harness = 'claude-code', confirm = true) => {
        cursor = 0
        // biome-ignore lint/correctness/useHookAtTopLevel: 测试调度器逐次执行完整钩子。
        return useProjectPermission(services, device, cwd, harness, {
          permissions: [
            { id: ':danger-full-access', confirm },
            { id: ':workspace', confirm: false },
            { id: ':read-only', confirm: false },
          ],
        })
      }
      available = false
      await assert.rejects(render('/project').persist(':danger-full-access'), /confirmFirst/)
      assert.equal(await render('/project').save(':danger-full-access', true), true)
      assert.equal(render('/project').notice, null)
      assert.equal(await render('/project').persist(':danger-full-access'), null)
      await assert.rejects(render('/project').persist(':danger-full-access'), /confirmFirst/)
      assert.equal(calls, 0, '旧设备完全静默，已确认的权限只用于本次创建')
      available = true
      states = []
      await assert.rejects(render().persist(':danger-full-access'), /confirmFirst/)
      assert.equal(calls, 0, '默认完全访问不能伪造确认')
      assert.equal(await render().save(':danger-full-access', true), true)
      assert.equal(calls, 1, '没有项目时必须发送保存请求，不能假报成功')
      assert.ok(opened.some(([d, p]) => d === 'remote' && p === ''))
      states = []
      assert.equal(render().permission, ':danger-full-access', '重开页面读取该 harness 的设备记忆')
      assert.equal(render().confirmed(':danger-full-access'), true)
      assert.equal(render(null, 'remote', 'pi', false).permission, null)
      assert.equal(render(null, 'remote', 'pi', false).confirmed(':danger-full-access'), false)
      await render(null, 'remote', 'pi', false).persist(':danger-full-access')
      assert.equal(render(null, 'remote', 'pi', false).permission, ':danger-full-access')
      assert.equal(render(null, 'remote', 'pi', false).confirmed(':danger-full-access'), false)
      await render().persist(':read-only')
      assert.equal(render().permission, ':read-only')
      assert.equal(render(null, 'remote', 'pi', false).permission, ':danger-full-access')
      assert.equal(render(null, 'other-device').permission, null)
      assert.equal(render('/other-project').permission, null)
      available = false
      assert.equal(await render('/project').save(':danger-full-access', true), true)
      assert.equal(render('/project').notice, null)
      assert.equal(render('/project').permission, ':danger-full-access')
      await render('/project').persist(':danger-full-access')
      await assert.rejects(render('/project').persist(':danger-full-access'), /confirmFirst/)
      available = true
      failure = '写入失败'
      assert.equal(await render('/project').save(':workspace', false), true)
      assert.match(render('/project').notice, /saveFailed/)
      assert.equal(render('/project').permission, ':workspace')
      assert.match(await render('/project').persist(':workspace'), /saveFailed/)
      assert.equal(await render('/project').save(':danger-full-access', true), true)
      await render('/project').persist(':danger-full-access')
      await assert.rejects(render('/project').persist(':danger-full-access'), /confirmFirst/)
      await render('/project', 'remote', 'pi', false).persist(':danger-full-access')
      failure = null
      assert.equal(await render('/project').save(':read-only', false), true)
      assert.equal(render('/project').notice, null, '可以重试保存')
      states = []
      for (const reason of ['timeout', 'unavailable', 'offline']) {
        states = []
        readFailure = {
          message: 'RpcAbortError: litch/projectPermission/read 在 30000 毫秒内未响应',
          text: { key: `permission.project.${reason}` },
        }
        const failed = render()
        assert.equal(failed.loading, false)
        assert.equal(failed.readFailed, true)
        assert.equal(failed.permission, null, '失败不能使用之前缓存的权限')
        assert.equal(failed.confirmed(':danger-full-access'), false)
        assert.equal(failed.notice, null, '临时读取失败不产生常驻提示')
        await assert.rejects(failed.persist(':danger-full-access'), /confirmFirst/)
        const before = calls
        await failed.persist(':workspace')
        assert.equal(calls, before, '读取失败不自动覆盖原记录')
        readFailure = undefined // 模拟核心重连或重新打开后发布成功状态。
        assert.equal(render().readFailed, false)
      }
      states = []
      failure = { code: 'unsupported', text: { key: 'permission.project.unavailable' } }
      assert.equal(await render('/race').persist(':workspace'), null)
      assert.equal(render('/race').notice, null, '保存时才发现旧设备也完全静默')

      // 新建页上换项目：没亲手选过的照新项目记下的预填；亲手选过的不被覆盖
      failure = null
      states = []
      await render('/remembered-full').persist(':read-only')
      await render('/remembered-workspace').persist(':workspace')
      states = []
      assert.equal(render('/remembered-full').permission, ':read-only')
      assert.equal(render('/remembered-workspace').permission, ':workspace', '没选过：照新项目预填')
      assert.equal(await render('/remembered-full').save(':workspace', false), true)
      assert.equal(
        render('/remembered-workspace').permission,
        ':workspace',
        '亲手选过：换项目仍是选的那一档',
      )
      assert.equal(await render('/remembered-workspace').save(':read-only', false), true)
      assert.equal(render('/remembered-full').permission, ':read-only', '换回来也还是选的那一档')
      assert.equal(
        render('/remembered-full', 'remote', 'pi', false).permission,
        null,
        '换了 harness 不作数：各 harness 的档位不同',
      )
      // 亲手选了完全访问再换到没确认过的项目：档位保留，发送前仍要在这个项目确认
      assert.equal(await render('/remembered-full').save(':danger-full-access', true, true), true)
      assert.equal(render('/unconfirmed').permission, ':danger-full-access')
      await assert.rejects(render('/unconfirmed').persist(':danger-full-access'), /confirmFirst/)
    } finally {
      delete globalThis.__permissionHooks
    }
  })
}
