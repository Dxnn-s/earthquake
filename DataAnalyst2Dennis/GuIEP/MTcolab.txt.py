//MT1.PY code//

from google.colab import drive
drive.mount('/content/drive', force_remount=True)

import pandas as pd
from matplotlib import pyplot as plt
data = pd.read_csv('/content/drive/My Drive/earthData/test1.csv')
data.head()
x = data.time
y = data.mag
plt.plot(x,y, "-")


///plot and bar
from google.colab import drive
drive.mount('/content/drive', force_remount=True)

import pandas as pd
from matplotlib import pyplot as plt
data = pd.read_csv('/content/drive/My Drive/earthData/test1.csv')
#data.head()
plt.figure(figsize=(8,5))
x = data.time
y = data.mag
plt.plot(x,y, "o")
plt.title('MT graph')
plt.xlabel('Time')
plt.ylabel('Magnitute')

plt.bar(x,y)
print(data.time[::3])
plt.xticks(data.time[::15])
plt.title('MT graph')
plt.xlabel('Time')
plt.ylabel('Magnitute')
plt.legend()
plt.show()

///plot and bar with annotation, for colab environment ****
from google.colab import drive
drive.mount('/content/drive', force_remount=True)

import pandas as pd
from matplotlib import pyplot as plt
data = pd.read_csv('/content/drive/My Drive/earthData/test1.csv')
#data.head()
plt.figure(figsize=(18,7))
x = data.time
y = data.mag
plt.plot(x,y, "o")

plt.title('MT graph')
plt.xlabel('Time')
plt.ylabel('Magnitute')

mtBar = plt.bar(x,y)

#for annotation
for Y in mtBar:
  plt.annotate(format(Y.get_height(), '.2f'),
                   (Y.get_x() + Y.get_width() / 2,
                    Y.get_height()), ha='center', va='center',
                   size=15, xytext=(0, 8),
                   textcoords='offset points')
#--------#print(data.time[::3])
plt.xticks(data.time[::15])
plt.title('MT graph')
plt.xlabel('Time')
plt.ylabel('Magnitute')
#plt.legend()
plt.show()

#2/20/2023, thin bar
from google.colab import drive
drive.mount('/content/drive', force_remount=True)

import pandas as pd
from matplotlib import pyplot as plt
data = pd.read_csv('/content/drive/My Drive/earthData/test1.csv')
#data.head()
plt.figure(figsize=(18,7))
x = data.time
y = data.mag
plt.plot(x,y, "o")

plt.title('MT graph')
plt.xlabel('Time')
plt.ylabel('Magnitute')

mtBar = plt.bar(x,y, width = 0.1)

#for annotation
for Y in mtBar:
  plt.annotate(format(Y.get_height(), '.1f'),
                   (Y.get_x() + Y.get_width() / 2,
                    Y.get_height()), ha='center', va='center',
                   size=15, xytext=(0, 8),
                   textcoords='offset points')
#--------#print(data.time[::3])
plt.xticks(data.time[::15])
plt.title('MT graph')
plt.xlabel('Time')
plt.ylabel('Magnitute')
#plt.legend()
plt.show()
