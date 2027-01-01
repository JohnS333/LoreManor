import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localPath, portablePath } from '../src/services/oneDrive.js'

test('resolves absolute paths against the OneDrive root they belong to', () => {
  const names = ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'] as const
  const previous = names.map((name) => process.env[name])

  try {
    process.env.OneDrive = 'C:\\Users\\test-user\\OneDrive - Work'
    process.env.OneDriveConsumer = 'C:\\Users\\test-user\\OneDrive'
    process.env.OneDriveCommercial = 'D:\\OneDriveCommercial'

    const consumerProject = 'C:\\Users\\test-user\\OneDrive\\Minecraft Stuff\\LoreManor'

    assert.equal(localPath(consumerProject), consumerProject)
    assert.equal(portablePath(consumerProject), 'OneDrive\\Minecraft Stuff\\LoreManor')
    assert.equal(
      portablePath('D:\\OneDriveCommercial\\Projects\\LoreManor'),
      'OneDrive\\Projects\\LoreManor',
    )
    assert.equal(
      localPath('OneDrive\\Minecraft Stuff\\LoreManor'),
      'C:\\Users\\test-user\\OneDrive - Work\\Minecraft Stuff\\LoreManor',
    )
  } finally {
    names.forEach((name, index) => {
      const value = previous[index]
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    })
  }
})
